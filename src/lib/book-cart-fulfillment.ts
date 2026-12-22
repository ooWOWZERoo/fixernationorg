import type Stripe from "stripe";
import { db } from "@/lib/db";
import { matchPaidLines } from "@/lib/book-cart-rules";
import { grantFreeBookGiftMembership } from "@/lib/book-orders";
import { attributeAffiliateCommissionForBookOrder } from "@/lib/commission";
import { enrollInJourneys } from "@/lib/automation";

export async function finalizeBookCart(stripe:Stripe,cs:Stripe.Checkout.Session) {
  const id=cs.metadata?.bookCartCheckoutId;
  if(!id || cs.mode!=="payment" || !["paid","no_payment_required"].includes(cs.payment_status))return;
  const cart=await db.bookCartCheckout.findUnique({where:{id},include:{orders:true}});
  if(!cart || cart.userId!==cs.metadata?.userId || (cart.stripeCheckoutSessionId && cart.stripeCheckoutSessionId!==cs.id) || cart.status==="CANCELED")throw new Error("Cart/session mismatch");
  if(cart.currency!==cs.currency || !cart.orders.length || cs.amount_total===null)throw new Error("Cart totals mismatch");
  // Stripe allocates discounts and taxes to each line. Never copy the entire session
  // total onto every order (which would multiply revenue and commissions).
  const items=await stripe.checkout.sessions.listLineItems(cs.id,{limit:100});
  if(items.has_more)throw new Error("Unexpected cart size");
  const amounts=matchPaidLines(cart.orders,items.data.map(i=>({
    stripePriceId:i.price?.id??"",quantity:i.quantity??0,amountTotal:i.amount_total,
  })),cs.amount_total);
  if(!amounts)throw new Error("Stripe line items do not match this cart");
  const shipping=(cs as unknown as {shipping_details?:{name?:string|null;address?:{line1?:string|null;line2?:string|null;city?:string|null;state?:string|null;postal_code?:string|null;country?:string|null}|null}}).shipping_details;
  await db.$transaction(async tx=>{
    const won=await tx.bookCartCheckout.updateMany({where:{id,status:"PENDING"},data:{status:"PAID",stripeCheckoutSessionId:cs.id,amountPaid:cs.amount_total}});
    if(!won.count)return; // Never regress shipped/delivered lines on repeated events.
    for(const line of amounts) {
      await tx.bookOrder.updateMany({where:{id:line.id,cartCheckoutId:id,status:"PENDING"},data:{
        status:"PAID",amountPaid:line.amountPaid,shippingName:shipping?.name??null,
        shippingAddressLine1:shipping?.address?.line1??null,shippingAddressLine2:shipping?.address?.line2??null,
        shippingCity:shipping?.address?.city??null,shippingState:shipping?.address?.state??null,
        shippingPostalCode:shipping?.address?.postal_code??null,shippingCountry:shipping?.address?.country??null,
      }});
    }
  });
  // Serialize post-payment effects per cart. If delivery crashes after a commission
  // succeeds, the existing sourceRef deduplication handles the retry. A paid/trial
  // member must not lose their subscription or partner role by buying books.
  await db.$transaction(async tx=>{
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${id}))`;
    const current=await tx.bookCartCheckout.findUnique({where:{id},select:{status:true,benefitsAppliedAt:true}});
    if(current?.status!=="PAID"||current.benefitsAppliedAt)return;
    const promo=cs.metadata?.promoCode,affiliate=cs.metadata?.affiliateId;
    if(promo&&affiliate) {
      // One cart/payment = one promo redemption and commission. The first
      // line is the legacy book-order attribution reference; gross is the cart total.
      const anchor=[...cart.orders].sort((a,b)=>a.id.localeCompare(b.id))[0];
      await attributeAffiliateCommissionForBookOrder({bookOrderId:anchor.id,affiliateId:affiliate,promoCode:promo,grossAmountCents:cs.amount_total});
    }
    const [membership,user]=await Promise.all([tx.userMembership.findUnique({where:{userId:cart.userId},select:{status:true,stripeSubscriptionId:true}}),tx.user.findUnique({where:{id:cart.userId},select:{role:true}})]);
    if(!membership?.stripeSubscriptionId && !["ACTIVE","TRIALING"].includes(membership?.status??"") && user && ["CONSUMER","MEMBER"].includes(user.role)){
      await grantFreeBookGiftMembership(cart.userId);
    }
    await tx.bookCartCheckout.update({where:{id},data:{benefitsAppliedAt:new Date()}});
    // One purchase-focused journey for the grouped order, not one per physical copy.
    enrollInJourneys({trigger:"BOOK_PURCHASED" as never,userId:cart.userId}).catch(()=>{});
  },{timeout:30000});
}
export async function expireBookCart(cs:Stripe.Checkout.Session) {
  const id=cs.metadata?.bookCartCheckoutId;if(!id)return;
  await db.$transaction(async tx=>{
    const group=await tx.bookCartCheckout.findUnique({where:{id},select:{userId:true,stripeCheckoutSessionId:true}});
    if(!group||group.userId!==cs.metadata?.userId||(group.stripeCheckoutSessionId&&group.stripeCheckoutSessionId!==cs.id))return;
    const result=await tx.bookCartCheckout.updateMany({where:{id,status:"PENDING"},data:{status:"CANCELED",stripeCheckoutSessionId:cs.id}});
    if(result.count)await tx.bookOrder.updateMany({where:{cartCheckoutId:id,status:"PENDING"},data:{status:"CANCELED"}});
  });
}
