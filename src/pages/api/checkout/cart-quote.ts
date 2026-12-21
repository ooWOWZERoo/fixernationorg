import type { NextApiRequest, NextApiResponse } from "next";
import { CartInputError, publicQuote, quoteBookCart } from "@/lib/book-cart-server";
export default async function handler(req:NextApiRequest,res:NextApiResponse) {
  res.setHeader("Cache-Control","no-store");
  if(req.method!=="POST") {res.setHeader("Allow","POST");return res.status(405).json({error:"Method not allowed"});}
  try {return res.json(publicQuote(await quoteBookCart(req.body?.items)));}
  catch(e) {if(e instanceof CartInputError)return res.status(400).json({error:e.message});return res.status(500).json({error:"Unable to load current book prices."});}
}
