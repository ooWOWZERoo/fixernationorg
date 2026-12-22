// Open synchronously from the user's click. Their Fixer Nation page stays available
// even if a hosted Stripe screen has no obvious back control.
export function reserveCheckoutWindow():Window|null {
  const w=window.open("about:blank","_blank");
  if(w){w.opener=null;try{w.document.title="Fixer Nation secure checkout";w.document.body.textContent="Preparing secure Stripe Checkout…";}catch{}}
  return w;
}
export function navigateCheckout(w:Window|null,value:unknown){
  if(typeof value!=="string")throw new Error("Checkout link unavailable.");
  // The URL comes only from our authenticated API response, which is
  // returned by Stripe. Preserve support for Stripe-hosted custom domains.
  const url=new URL(value);
  if(url.protocol!=="https:" || url.username || url.password)throw new Error("Unexpected checkout destination.");
  if(w&&!w.closed)w.location.replace(url.href);else window.location.assign(url.href);
}
