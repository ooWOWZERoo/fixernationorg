import Head from "next/head";
import Link from "next/link";
import { useEffect, useState, useRef } from "react";
import { useRouter } from "next/router";
import { useSession } from "next-auth/react";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { useBookCart } from "@/components/cart/CartProvider";
import { money } from "@/lib/book-cart-rules";
import type { CartQuotePublic } from "@/lib/book-cart-server";
import { reserveCheckoutWindow,navigateCheckout } from "@/lib/checkout-window";
import type { NextPageWithLayout } from "@/types/next";
const CartPage:NextPageWithLayout=()=>{
  const cart=useBookCart();const router=useRouter();const {status}=useSession();
  const [quote,setQuote]=useState<CartQuotePublic|null>(null),[error,setError]=useState(""),[loading,setLoading]=useState(false),[opening,setOpening]=useState(false),[opened,setOpened]=useState(false);
  const checkoutWindow=useRef<Window|null>(null);
  const itemKey=JSON.stringify(cart.items);
  useEffect(()=>{
    if(!cart.ready||!cart.items.length){setQuote(null);setLoading(false);return;}
    const controller=new AbortController();setLoading(true);setQuote(null);setError("");
    fetch("/api/checkout/cart-quote",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({items:JSON.parse(itemKey)}),signal:controller.signal})
      .then(async r=>{const v=await r.json();if(!r.ok)throw Error(v.error??"Unable to load prices.");if(!controller.signal.aborted)setQuote(v);})
      .catch(e=>{if(!controller.signal.aborted)setError(e.message);}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return()=>controller.abort();
  },[itemKey,cart.ready]);
  async function checkout(){
    if(status!=="authenticated"){router.push("/signin?callbackUrl=%2Fcart");return;}
    if(!quote||quote.missing.length||loading)return;
    if(checkoutWindow.current&&!checkoutWindow.current.closed){checkoutWindow.current.focus();return;}
    const w=reserveCheckoutWindow();checkoutWindow.current=w;setOpening(true);setError("");
    try {
      const r=await fetch("/api/checkout/create-cart-session",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({items:cart.items,promoCode:cart.promo.trim()||undefined})});
      const d=await r.json();if(!r.ok)throw Error(d.error??"Unable to start checkout.");
      navigateCheckout(w,d.url);setOpened(!!w&&!w.closed);
    }catch(e){w?.close();setError(e instanceof Error?e.message:"Unable to start checkout.");}
    finally{setOpening(false);}
  }
  return <><Head><title>Shopping Cart — Fixer Nation</title></Head><section className="mx-auto max-w-6xl px-4 py-10 sm:px-6 lg:px-8">
    <Link href="/books" className="text-sm font-bold text-navy no-underline hover:underline">← Continue shopping</Link>
    <h1 className="mt-4 font-display text-4xl font-normal text-navy">Your shopping cart</h1>
    <p className="mt-2 text-ink-soft">Review your physical books before proceeding to secure checkout. Membership subscriptions are managed separately.</p>
    {router.query.checkout==="cancelled"&&<p role="status" className="mt-5 rounded-xl border border-navy/10 bg-cream-panel p-4 text-navy">Checkout was not completed. Your cart is still here.</p>}
    {opened&&<p role="status" className="mt-5 rounded-xl bg-cream-panel p-4 text-sm text-navy">Stripe Checkout opened in a separate tab. Return here or close that tab at any time. Do not start another payment if you already completed one.</p>}
    {error&&<p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-red-700">{error}</p>}
    {!cart.ready?<p className="mt-8">Loading your cart…</p>:cart.items.length===0?<div className="mt-8 rounded-2xl border border-navy/10 bg-white p-10 text-center"><h2 className="font-display text-2xl text-navy">Your cart is empty</h2><Link href="/books" className="mt-5 inline-block rounded-lg bg-amber px-5 py-3 font-bold text-navy-dark no-underline">Browse books</Link></div>:<div className="mt-8 grid gap-6 lg:grid-cols-[1.55fr_1fr]">
      <div className="space-y-3">{loading&&<p role="status">Checking current prices…</p>}{cart.items.map(i=>{
        const line=quote?.lines.find(l=>l.priceId===i.priceId);
        return <article key={i.priceId} className="rounded-xl border border-navy/10 bg-white p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>{line?<><Link href={"/books/"+line.slug} className="font-bold text-navy">{line.name}</Link><p className="text-sm text-ink-soft">{line.format} · {money(line.unitAmount,line.currency)} each</p></>:<p className="font-semibold text-navy">{quote?"This edition is no longer available":"Book edition"}</p>}</div>
            {line&&<strong className="text-navy">{money(line.subtotal,line.currency)}</strong>}
          </div><div className="mt-3 flex flex-wrap items-center gap-3">
            <label className="text-sm font-semibold text-navy" htmlFor={"qty-"+i.priceId}>Quantity</label>
            <select id={"qty-"+i.priceId} value={i.quantity} disabled={opening} onChange={e=>{if(!cart.setQty(i.priceId,Number(e.target.value)))setError("Maximum 50 books per cart.");}} className="rounded-lg border border-navy/15 bg-white px-3 py-2 text-sm">{Array.from({length:20},(_,x)=>x+1).map(n=><option key={n} value={n}>{n}</option>)}</select>
            <button type="button" disabled={opening} className="text-sm font-bold text-navy underline" onClick={()=>cart.setQty(i.priceId,0)}>Remove</button>
          </div></article>;
      })}</div>
      <aside className="h-fit rounded-2xl border border-navy/10 bg-white p-6">
        <h2 className="font-display text-2xl text-navy">Order summary</h2>
        <div className="mt-5 flex justify-between gap-2 text-sm"><span>{cart.count} book{cart.count===1?"":"s"}</span><strong>{quote&&!quote.missing.length?money(quote.subtotal,quote.currency):"—"}</strong></div>
        <label className="mt-5 block text-sm font-bold text-navy" htmlFor="cart-promo">Promo code (optional)</label>
        <input id="cart-promo" value={cart.promo} maxLength={40} onChange={e=>cart.setPromo(e.target.value)} className="mt-2 w-full rounded-lg border border-navy/15 bg-white px-3 py-2 text-sm"/>
        <p className="mt-3 text-xs text-ink-soft">Any eligible discount and final payment total are confirmed in Stripe. Shipping address is collected at checkout.</p>
        <button type="button" disabled={!quote||!!quote.missing.length||loading||opening||status==="loading"} onClick={checkout} className="mt-5 w-full rounded-lg bg-amber px-4 py-3 font-bold text-navy-dark disabled:opacity-50">{opening?"Opening Stripe…":status==="authenticated"?"Continue to secure checkout":"Sign in to checkout"}</button>
        <p className="mt-3 text-xs text-ink-soft">Checkout opens in a separate tab when supported. If your browser blocks new tabs, use the back button on Stripe to return.</p>
        <Link href="/books" className="mt-5 block text-center text-sm font-semibold text-navy underline">Continue shopping</Link>
      </aside>
    </div>}
  </section></>;
};
CartPage.getLayout=page=><SiteLayout>{page}</SiteLayout>;
export default CartPage;
