// The buyer and the seller of a booking write to each other here. It uses the site's conversation tables, but who may read
// and write comes from the booking every time, not from a list of participants. So somebody who leaves the seller's team is
// out at once, and the general messages pages never show the thread or put other messages in it.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { bookingPath, sellerBookingPath } from "./booking-text";
import { BuyerError, MarketRuleError } from "./errors";
import { hasSellerRole } from "./seller-rules";

export const MESSAGE_MAX = 5000;
/** What's shown: the newest ones. */
const SHOWN = 200;
const NOTICE = "MARKET_BOOKING_MESSAGE";

export interface ThreadAccess {
  bookingId: string;
  side: "BUYER" | "SELLER";
  canSend: boolean;
}

/**
 * The buyer, and the seller's owner and managers. Staff can read, as they can the booking. Null for everyone else, and while
 * the deposit isn't paid: the seller doesn't know about the booking until then.
 */
export async function threadAccess(bookingId: string, userId: string): Promise<ThreadAccess | null> {
  const b = await db.booking.findFirst({
    where: { id: bookingId, orderLine: { subOrder: { order: { paidAt: { not: null } } } } },
    select: { id: true, buyerId: true, seller: { select: { members: { where: { userId }, select: { role: true } } } } },
  });
  if (!b) return null;
  if (b.buyerId === userId) return { bookingId: b.id, side: "BUYER", canSend: true };
  const [member] = b.seller.members;
  return member ? { bookingId: b.id, side: "SELLER", canSend: hasSellerRole(member.role, "MANAGER") } : null;
}

export interface ThreadMessage {
  id: string;
  body: string;
  sentAt: string;
  /** From the reader's own side. */
  ours: boolean;
  /** The shop, or the buyer's name. */
  from: string;
}

/** Everyone on the seller's side writes as the shop, so the buyer doesn't learn who works there. */
export async function loadThread(a: ThreadAccess): Promise<ThreadMessage[]> {
  const b = await db.booking.findUniqueOrThrow({ where: { id: a.bookingId }, select: { conversationId: true, buyerId: true, buyer: { select: { name: true } }, seller: { select: { displayName: true } } } });
  if (!b.conversationId) return [];
  const rows = await db.directMessage.findMany({ where: { conversationId: b.conversationId, deletedAt: null }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: SHOWN, select: { id: true, body: true, senderId: true, createdAt: true } });
  return rows.reverse().map((m) => {
    const byBuyer = m.senderId === b.buyerId;
    return { id: m.id, body: m.body, sentAt: m.createdAt.toISOString(), ours: byBuyer === (a.side === "BUYER"), from: byBuyer ? b.buyer.name ?? "The buyer" : b.seller.displayName };
  });
}

/** The row lock makes two first messages share one conversation. */
async function conversationOf(tx: Prisma.TransactionClient, bookingId: string): Promise<string> {
  await tx.$queryRaw`SELECT 1 AS locked FROM "Booking" WHERE "id" = ${bookingId} FOR UPDATE`;
  const { conversationId } = await tx.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { conversationId: true } });
  if (conversationId) return conversationId;
  const { id } = await tx.conversation.create({ data: {} });
  await tx.booking.update({ where: { id: bookingId }, data: { conversationId: id } });
  return id;
}

/** Saves the message and tells the other side there is one. What it says stays in the thread. */
export async function sendMessage(a: ThreadAccess, userId: string, text: string): Promise<void> {
  if (!a.canSend) throw new MarketRuleError("role_not_allowed", "Only the owner and managers can write to a buyer.", 403);
  const body = text.trim();
  if (!body) throw new BuyerError("message_empty", "Write something first.", 400);
  if (body.length > MESSAGE_MAX) throw new BuyerError("message_too_long", "That's too long. Keep it under " + MESSAGE_MAX + " characters.", 400);
  await db.$transaction(async (tx) => {
    const conversationId = await conversationOf(tx, a.bookingId);
    await tx.directMessage.create({ data: { conversationId, senderId: userId, body } });
    await tx.conversation.update({ where: { id: conversationId }, data: { updatedAt: new Date() } });
    const b = await tx.booking.findUniqueOrThrow({
      where: { id: a.bookingId },
      select: { sellerId: true, buyerId: true, orderLine: { select: { titleSnapshot: true } }, seller: { select: { displayName: true, members: { where: { role: { in: ["OWNER", "MANAGER"] } }, select: { userId: true } } } } },
    });
    const toBuyer = a.side === "SELLER";
    const to = toBuyer ? [b.buyerId] : b.seller.members.map((m) => m.userId);
    const link = toBuyer ? bookingPath(a.bookingId) : sellerBookingPath(b.sellerId, a.bookingId);
    // One waiting notice says enough, however many messages there are.
    const told = new Set((await tx.notification.findMany({ where: { userId: { in: to }, type: NOTICE, link, readAt: null }, select: { userId: true } })).map((n) => n.userId));
    await tx.notification.createMany({
      data: to.filter((id) => !told.has(id)).map((id) => ({
        userId: id, type: NOTICE, link,
        title: toBuyer ? "New message from " + b.seller.displayName : "New message from a buyer",
        body: "It's about " + b.orderLine.titleSnapshot + ". Open the booking to read it.",
      })),
    });
  });
}
