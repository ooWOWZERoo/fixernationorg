import Head from "next/head";
import Link from "next/link";
import { useEffect } from "react";
import { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { useBookCart } from "@/components/cart/CartProvider";
import { money } from "@/lib/book-cart-rules";
import type { NextPageWithLayout } from "@/types/next";
type Line={id:string;priceId:string;quantity:number;name:string;format:string|null;status:string;amountPaid:number|null};
type Props={id:string;status:string;currency:string;amountPaid:number|null;lines:Line[]};
const CartConfirmation:NextPageWithLayout<Props>=({id,status,currency,amountPaid,lines})=>{
  const cart=useBookCart();
  useEffect(()=>{if(cart.ready&&status==="PAID")cart.removePurchased(id,lines);},[id,status,cart.ready,cart.removePurchased,lines]);
  return <><Head><title>Book Order — Fixer Nation</title></Head><section className="mx-auto max-w-3xl px-4 py-10">
    <h1 className="font-display text-4xl text-navy">{status==="PAID"?"Thank you for your order":status==="CANCELED"?"Checkout expired":"Payment confirmation pending"}</h1>
    <p className="mt-3 text-ink-soft">{status==="PAID"?"Your payment is confirmed. Your books will be fulfilled through the existing book order process.":status==="CANCELED"?"This checkout was not completed. Return to the cart to start again.":"We are waiting for payment confirmation from Stripe. Refresh this page to check status before starting a new checkout."}</p>
    <div className="mt-6 space-y-3 rounded-2xl border border-navy/10 bg-white p-6">
      {lines.map(l=><div key={l.id} className="flex justify-between gap-3 border-b border-navy/10 pb-3 last:border-0"><div><Link href={"/account/book-orders/"+l.id} className="font-bold text-navy">{l.name}</Link><p className="text-sm text-ink-soft">{l.format??"Physical book"} · Quantity {l.quantity} · {l.status}</p></div><div className="font-semibold text-navy">{l.amountPaid===null?"Pending":money(l.amountPaid,currency)}</div></div>)}
      {amountPaid!==null&&<p className="flex justify-between font-bold text-navy"><span>Total paid</span><span>{money(amountPaid,currency)}</span></p>}
    </div>
    <div className="mt-6 flex flex-wrap gap-4"><Link href="/books" className="rounded-lg bg-amber px-5 py-3 font-bold text-navy-dark no-underline">Continue shopping</Link><Link href="/cart" className="rounded-lg border border-navy/20 px-5 py-3 font-bold text-navy no-underline">Return to cart</Link></div>
  </section></>;
};
CartConfirmation.getLayout=page=><SiteLayout>{page}</SiteLayout>;
export default CartConfirmation;
export const getServerSideProps:GetServerSideProps<Props>=async ctx=>{
  const session=await getServerSession(ctx.req,ctx.res,authOptions);
  if(!session?.user?.id)return {redirect:{destination:"/signin?callbackUrl="+encodeURIComponent(ctx.resolvedUrl),permanent:false}};
  const id=String(ctx.params?.id??"");
  const row=await db.bookCartCheckout.findFirst({where:{id,userId:session.user.id},include:{orders:{include:{product:{select:{name:true}},price:{select:{bookFormat:{select:{format:true}}}}}}}});
  if(!row)return {notFound:true};
  ctx.res.setHeader("Cache-Control","private, no-store");
  return {props:{id:row.id,status:row.status,currency:row.currency,amountPaid:row.amountPaid,lines:row.orders.map(o=>({id:o.id,priceId:o.priceId,quantity:o.quantity,name:o.product.name,format:o.price.bookFormat?.format??null,status:o.status,amountPaid:o.amountPaid}))}};
};
