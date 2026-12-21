import { db } from "@/lib/db";
import { normalizeCartItems, type CartItem } from "@/lib/book-cart-rules";
import { BOOK_FORMAT_LABEL } from "@/lib/book-formats";

export class CartInputError extends Error {}
export async function quoteBookCart(input: unknown) {
  const items = normalizeCartItems(input);
  if (!items || !items.length) throw new CartInputError("Your cart is empty or has invalid quantities.");
  const prices = await db.price.findMany({
    where: { id: { in:items.map(i=>i.priceId) }, active:true, interval:"ONE_TIME", product:{type:"BOOK",active:true}, stripePriceId:{not:null} },
    select: { id:true, productId:true, amount:true, currency:true, stripePriceId:true,
      product:{select:{name:true,slug:true,imageUrl:true}},
      bookFormat:{select:{format:true,productId:true}} },
  });
  const available = new Map(prices.filter(p => p.bookFormat && p.bookFormat.productId===p.productId && p.bookFormat.format!=="DIGITAL").map(p=>[p.id,p]));
  const missing: string[] = [];
  const lines = items.flatMap(i=>{
    const p=available.get(i.priceId);
    if (!p || !p.stripePriceId || !p.bookFormat || p.amount<0) { missing.push(i.priceId); return []; }
    return [{...i,productId:p.productId, name:p.product.name,slug:p.product.slug,imageUrl:p.product.imageUrl,
      format:BOOK_FORMAT_LABEL[p.bookFormat.format],unitAmount:p.amount,currency:p.currency.toLowerCase(),
      stripePriceId:p.stripePriceId,subtotal:p.amount*i.quantity}];
  });
  const currencies=new Set(lines.map(i=>i.currency));
  if(currencies.size>1) throw new CartInputError("Books in different currencies must be purchased separately.");
  return {lines,missing,currency:lines[0]?.currency??"usd",subtotal:lines.reduce((n,l)=>n+l.subtotal,0)};
}
export type CartQuote = Awaited<ReturnType<typeof quoteBookCart>>;
export type CartQuotePublic = {lines:Omit<CartQuote["lines"][number],"stripePriceId">[];missing:string[];currency:string;subtotal:number};
export function publicQuote(quote:CartQuote):CartQuotePublic {
  return {...quote,lines:quote.lines.map(({stripePriceId:_private,...line})=>line)};
}
