import Link from "next/link";
import { useBookCart } from "@/components/cart/CartProvider";
export function CartLink(){
  const {count}=useBookCart();
  return <Link href="/cart" aria-label={`Shopping cart, ${count} item${count===1?"":"s"}`} data-testid="book-cart-link" className="relative flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-2 text-sm font-bold text-navy no-underline hover:bg-cream-panel">
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5"><path d="M2 3h2l3 12h12l3-9H5"/><circle cx="9" cy="20" r="1.4"/><circle cx="18" cy="20" r="1.4"/></svg><span className="hidden sm:inline">Cart</span><span className="rounded-full bg-amber px-1.5 text-xs text-navy-dark">{count}</span>
  </Link>;
}
