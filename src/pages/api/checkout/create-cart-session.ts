import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { siteOrigin } from "@/lib/site-origin";
import { getStripe, isMissingStripeCustomer } from "@/lib/stripe";
import { quoteBookCart, CartInputError } from "@/lib/book-cart-server";
import { normalizePromoCode, validatePromoCode, PROMO_CODE_INVALID_MESSAGE } from "@/lib/promo-codes";
import type Stripe from "stripe";

export default async function handler(req:NextApiRequest,res:NextApiResponse) {
  res.setHeader("Cache-Control","no-store");
  if(req.method!=="POST"){res.setHeader("Allow","POST");return res.status(405).json({error:"Method not allowed"});}
  const session=await getServerSession(req,res,authOptions);
  if(!session?.user?.id)return res.status(401).json({error:"Sign in to continue"});
  if(req.body?.promoCode!==undefined && (typeof req.body.promoCode!=="string" || req.body.promoCode.length>40))return res.status(400).json({error:PROMO_CODE_INVALID_MESSAGE});
  try {
    const quote=await quoteBookCart(req.body?.items);
    if(quote.missing.length || !quote.lines.length)return res.status(400).json({error:"One or more books are unavailable. Update your cart and retry."});
    const rawPromo=normalizePromoCode(req.body?.promoCode);
    const promo=rawPromo?await validatePromoCode(rawPromo):null;
    if(rawPromo&&!promo)return res.status(400).json({error:PROMO_CODE_INVALID_MESSAGE});
    const user=await db.user.findUnique({where:{id:session.user.id},select:{id:true,email:true,stripeCustomerId:true}});
    if(!user)return res.status(404).json({error:"User not found"});
    const stripe=getStripe();
    // Stripe Price objects are immutable: do not charge an old synced amount
    // if a catalog administrator has subsequently revised the local price.
    for(const line of quote.lines){
      const actual=await stripe.prices.retrieve(line.stripePriceId);
      if(!actual.active || actual.type!=="one_time" || actual.unit_amount!==line.unitAmount || actual.currency!==line.currency)
        return res.status(409).json({error:"A book price has changed. Please contact support before checking out."});
    }
    const base=siteOrigin();
    const createCustomer=async()=>{
      const c=await stripe.customers.create({email:user.email??undefined,metadata:{userId:user.id}});
      await db.user.update({where:{id:user.id},data:{stripeCustomerId:c.id}});
      return c.id;
    };
    let customer=user.stripeCustomerId??await createCustomer();
    const order=await db.bookCartCheckout.create({data:{
      userId:user.id,currency:quote.currency,
      orders:{create:quote.lines.map(l=>({userId:user.id,productId:l.productId,priceId:l.priceId,
        quantity:l.quantity,stripePriceAtCheckout:l.stripePriceId}))}
    },select:{id:true}});
    const params=(customer:string):Stripe.Checkout.SessionCreateParams=>({
      customer,mode:"payment",payment_method_types:["card"],shipping_address_collection:{allowed_countries:["US","CA"]},
      line_items:quote.lines.map(l=>({price:l.stripePriceId,quantity:l.quantity})),
      ...(promo?{discounts:[{coupon:promo.stripeCouponId}]}:{}),
      metadata:{bookCartCheckoutId:order.id,userId:user.id,...(promo?{promoCode:promo.code,affiliateId:promo.affiliateId}:{})},
      success_url:base+"/account/book-orders/cart/"+order.id+"?checkout=success",
      cancel_url:base+"/cart?checkout=cancelled",
    });
    let cs:Stripe.Checkout.Session;
    try{cs=await stripe.checkout.sessions.create(params(customer),{idempotencyKey:"book-cart-"+order.id});}
    catch(e){if(!isMissingStripeCustomer(e))throw e;customer=await createCustomer();cs=await stripe.checkout.sessions.create(params(customer),{idempotencyKey:"book-cart-"+order.id+"-customer"});}
    await db.bookCartCheckout.update({where:{id:order.id},data:{stripeCheckoutSessionId:cs.id}});
    if(!cs.url)throw new Error("Missing Stripe checkout URL");
    return res.json({url:cs.url});
  } catch(e) {
    if(e instanceof CartInputError)return res.status(400).json({error:e.message});
    console.error("[book-cart] checkout creation failed",{name:e instanceof Error?e.name:"unknown"});
    return res.status(500).json({error:"Unable to start checkout. Your cart has been preserved."});
  }
}
