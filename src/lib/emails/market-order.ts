// Emails after a marketplace order is paid. Same look as the seller invite.
// Never add the delivery address here: email isn't a private place for it.
import { formatCents } from "../market/terms-form";
import { build } from "./market-seller-invite";

export interface OrderItem {
  title: string;
  quantity: number;
}

const itemText = (i: OrderItem) => i.quantity + " x " + i.title;
const subjectFor = (simulated: boolean, text: string) => (simulated ? "[Simulated] " : "") + text;

export function buildOrderPaidEmail(o: { orderId: string; totalCents: number; simulated: boolean; sellers: { name: string; items: OrderItem[] }[]; url: string }) {
  return build({
    subject: subjectFor(o.simulated, "Your Fixer Market order is confirmed"),
    heading: "Thanks for your order",
    greeting: "Hi there,",
    paragraphs: [
      `Your payment of ${formatCents(o.totalCents)} went through. Here's what you bought:`,
      ...o.sellers.flatMap((s) => ["From " + s.name + ":", ...s.items.map(itemText)]),
      o.sellers.length > 1 ? "Each seller ships their own items, so they may turn up on different days." : "The seller will pack your order and ship it to you.",
      "Your order number is " + o.orderId + ".",
    ],
    button: "See your order",
    url: o.url,
    footer: "You're getting this because you bought something on Fixer Market.",
  });
}

export function buildNewOrderEmail(o: { orderId: string; simulated: boolean; shopName: string; items: OrderItem[]; url: string }) {
  return build({
    subject: subjectFor(o.simulated, "You have a new order on Fixer Market"),
    heading: "You made a sale",
    greeting: "Hi there,",
    paragraphs: [
      `Someone just paid for an order from ${o.shopName}:`,
      ...o.items.map(itemText),
      "Order number: " + o.orderId,
      "We keep the buyer's address out of email to protect their privacy.",
    ],
    button: "Go to your seller page",
    url: o.url,
    footer: "You're getting this because you own this shop on Fixer Market.",
  });
}

export function buildOrderShippedEmail(o: { orderId: string; simulated: boolean; shopName: string; items: OrderItem[]; carrier: string; trackingNumber: string; url: string }) {
  return build({
    subject: subjectFor(o.simulated, "Your Fixer Market order has shipped"),
    heading: "Your order is on its way",
    greeting: "Hi there,",
    paragraphs: [
      `${o.shopName} sent your order:`,
      ...o.items.map(itemText),
      `Carrier: ${o.carrier}`,
      `Tracking number: ${o.trackingNumber}`,
      "Order number: " + o.orderId,
    ],
    button: "See your order",
    url: o.url,
    footer: "You're getting this because you bought something on Fixer Market.",
  });
}

export function buildOrderCanceledEmail(o: { orderId: string; simulated: boolean; shopName: string; items: OrderItem[]; amountCents: number; url: string }) {
  return build({
    subject: subjectFor(o.simulated, "Your Fixer Market order was canceled"),
    heading: "The seller canceled your order",
    greeting: "Hi there,",
    paragraphs: [
      `${o.shopName} can't send your order, and we're sorry about that. These items won't ship:`,
      ...o.items.map(itemText),
      `We're refunding ${formatCents(o.amountCents)} to the card you paid with. Your bank may take a few days to show it.`,
      "Order number: " + o.orderId,
    ],
    button: "See your order",
    url: o.url,
    footer: "You're getting this because you bought something on Fixer Market.",
  });
}

export function buildRefundEmail(o: { orderId: string; simulated: boolean; amountCents: number; url: string }) {
  return build({
    subject: subjectFor(o.simulated, "Your Fixer Market refund"),
    heading: "You've been refunded",
    greeting: "Hi there,",
    paragraphs: [
      `We sent ${formatCents(o.amountCents)} back to the card you paid with. Your bank may take a few days to show it.`,
      "Order number: " + o.orderId,
    ],
    button: "See your order",
    url: o.url,
    footer: "You're getting this because you bought something on Fixer Market.",
  });
}
