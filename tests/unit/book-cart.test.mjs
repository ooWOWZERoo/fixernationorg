import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
const code=ts.transpileModule(fs.readFileSync(new URL('../../src/lib/book-cart-rules.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2020}}).outputText;
const {normalizeCartItems,changeCartQuantity,matchPaidLines}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
test('cart bounds and duplicate price IDs are rejected',()=>{
  for(const items of [[{priceId:"x",quantity:0}],[{priceId:"x",quantity:21}],[{priceId:"x",quantity:1.5}],[{priceId:"x",quantity:1},{priceId:"x",quantity:2}],[{priceId:"x",quantity:20},{priceId:"y",quantity:20},{priceId:"z",quantity:11}]])assert.equal(normalizeCartItems(items),null);
  assert.deepEqual(normalizeCartItems([{priceId:"x",quantity:2,amount:1}]),[{priceId:"x",quantity:2}]);
});
test('quantity edits and removals preserve other items',()=>{
  assert.deepEqual(changeCartQuantity([{priceId:"x",quantity:2},{priceId:"y",quantity:1}],"x",0),[{priceId:"y",quantity:1}]);
  assert.deepEqual(changeCartQuantity([], "x", 2),[{priceId:"x",quantity:2}]);
});
test('Stripe totals reconcile exactly once per line and quantity',()=>{
  const order=[{id:"a",stripePriceAtCheckout:"price_a",quantity:2},{id:"b",stripePriceAtCheckout:"price_b",quantity:1}];
  const lines=[{stripePriceId:"price_b",quantity:1,amountTotal:1600},{stripePriceId:"price_a",quantity:2,amountTotal:2100}];
  assert.deepEqual(matchPaidLines(order,lines,3700),[{id:"a",amountPaid:2100},{id:"b",amountPaid:1600}]);
  assert.equal(matchPaidLines(order,lines,4000),null);
  assert.equal(matchPaidLines(order,[lines[0],{...lines[1],quantity:1}],3700),null);
  assert.equal(matchPaidLines(order,[lines[0],{...lines[0]}],3200),null);
});
