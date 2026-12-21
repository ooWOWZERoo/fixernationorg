import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { changeCartQuantity, normalizeCartItems, type CartItem } from "@/lib/book-cart-rules";
const KEY="fno-book-cart-v1";
type CartState={items:CartItem[];promo:string};
const empty:CartState={items:[],promo:""};
function read(value:string|null):CartState {
  try {const v=JSON.parse(value??"null");return {items:normalizeCartItems(v?.items)??[],promo:typeof v?.promo==="string"?v.promo.slice(0,40):""};}
  catch{return empty;}
}
type CartContextValue=CartState&{ready:boolean;count:number;add:(id:string,promo?:string)=>boolean;setQty:(id:string,qty:number)=>boolean;setPromo:(promo:string)=>void;removePurchased:(cartId:string,lines:CartItem[])=>void};
const Context=createContext<CartContextValue|null>(null);
export function CartProvider({children}:{children:ReactNode}){
  const [state,setState]=useState<CartState>(empty),[ready,setReady]=useState(false);
  useEffect(()=>{
    try{setState(read(localStorage.getItem(KEY)));}catch{}
    setReady(true);
    const onStorage=(e:StorageEvent)=>{if(e.key===KEY)setState(read(e.newValue));};
    window.addEventListener("storage",onStorage);return()=>window.removeEventListener("storage",onStorage);
  },[]);
  function save(next:CartState){setState(next);try{localStorage.setItem(KEY,JSON.stringify(next));}catch{}}
  function setQty(id:string,qty:number){
    const items=changeCartQuantity(state.items,id,qty);if(!items)return false;save({...state,items});return true;
  }
  function add(id:string,promo?:string){
    const items=changeCartQuantity(state.items,id,(state.items.find(i=>i.priceId===id)?.quantity??0)+1);
    if(!items)return false;save({items,promo:promo?.trim().slice(0,40)||state.promo});return true;
  }
  function removePurchased(id:string,lines:CartItem[]){
    try {
      const marker=KEY+"-paid-"+id;if(localStorage.getItem(marker))return;
      const latest=read(localStorage.getItem(KEY));
      const items=latest.items.flatMap(i=>{const qty=i.quantity-(lines.find(l=>l.priceId===i.priceId)?.quantity??0);return qty>0?[{...i,quantity:qty}]:[];});
      localStorage.setItem(marker,"1");save({items,promo:items.length?latest.promo:""});
    }catch{/* Purchase data is confirmed server-side even if storage is unavailable. */}
  }
  return <Context.Provider value={{...state,ready,count:state.items.reduce((n,i)=>n+i.quantity,0),add,setQty,setPromo:promo=>save({...state,promo:promo.slice(0,40)}),removePurchased}}>{children}</Context.Provider>;
}
export function useBookCart(){const c=useContext(Context);if(!c)throw new Error("CartProvider required");return c;}
