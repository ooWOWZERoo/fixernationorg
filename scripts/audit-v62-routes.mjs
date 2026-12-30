// Read-only audit; run from repository root. Does not invoke any handlers.
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
const root = process.cwd();
const baseline = JSON.parse(fs.readFileSync(path.join(root, 'docs/v62-route-baseline.json'), 'utf8'));
function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
}
const pages = path.join(root, 'src/pages');
const files = walk(pages).filter(f => /\.(tsx?|jsx?)$/.test(f));
const actual = files.map(f => '/' + path.relative(pages, f).split(path.sep).join('/').replace(/\.(tsx?|jsx?)$/, '').replace(/(^|\/)index$/, '')).sort();
function counts(values) {const m = new Map(); for (const x of values) m.set(x, (m.get(x) || 0) + 1); return m;}
// Explicit approved V6.2 cart extension; baseline remains unchanged.
const cartRoutes = ["/cart", "/api/checkout/cart-quote", "/api/checkout/create-cart-session", "/account/book-orders/cart/[id]"];
// Explicit approved Fixer Nation Insights routes (docs/FNO_INSIGHTS.md); baseline remains unchanged.
const insightsRoutes = ["/admin/insights", "/admin/insights/realtime", "/admin/insights/settings", "/api/admin/insights/realtime", "/api/admin/insights/settings", "/api/analytics/collect", "/api/public/analytics-config",
  "/admin/insights/audience", "/admin/insights/acquisition", "/admin/insights/pages", "/admin/insights/funnels", "/admin/insights/campaigns", "/admin/insights/engagement", "/admin/insights/growth", "/api/admin/insights/report", "/api/admin/insights/export", "/api/admin/insights/visits"];
// Explicit approved Fixer Market routes (docs/market/BUILD_SPEC.md); baseline remains unchanged. Each market sprint appends its own.
const marketRoutes = ["/market", "/admin/market", "/api/admin/market/flags", "/api/admin/market/rules", "/api/admin/market/readiness",
  "/api/admin/market/sellers", "/api/admin/market/sellers/[id]", "/api/admin/market/sellers/[id]/members", "/api/admin/market/documents", "/api/admin/market/documents/[id]/publish", "/api/admin/market/doc-values", "/api/admin/market/terms", "/api/admin/market/terms/resolve",
  "/admin/market/sellers", "/admin/market/sellers/[id]", "/api/admin/market/sellers/[id]/audit", "/admin/market/documents", "/admin/market/terms",
  "/account/seller", "/account/seller/agreement", "/account/seller/connect/return", "/account/seller/connect/refresh", "/api/account/seller-nav", "/api/market/seller/agreement", "/api/market/seller/connect/start", "/api/market/seller/connect/status", "/api/admin/market/sellers/[id]/connect-refresh",
  "/admin/market/ledger", "/api/admin/market/ledger", "/api/admin/market/ledger/reconcile", "/api/admin/market/commission-check",
  "/api/admin/market/terms/targets",
  "/account/seller/listings", "/account/seller/listings/new", "/account/seller/listings/[id]", "/account/seller/shipping",
  "/api/market/seller/listings", "/api/market/seller/listings/[id]", "/api/market/seller/listings/[id]/submit", "/api/market/seller/listings/[id]/unpublish",
  "/api/market/seller/listings/[id]/territories", "/api/market/seller/listings/[id]/variants/[variantId]", "/api/market/seller/shipping", "/api/market/seller/shipping/[id]",
  "/api/market/seller/territories",
  "/market/invite/[token]", "/api/market/invite/accept", "/api/admin/market/invitations", "/api/admin/market/invitations/[id]",
  "/admin/market/moderation", "/admin/market/categories", "/api/admin/market/moderation", "/api/admin/market/moderation/[id]", "/api/admin/market/moderation/[id]/decision",
  "/api/admin/market/categories", "/api/admin/market/categories/[id]", "/api/admin/market/categories/reorder",
  "/market/c/[slug]", "/market/l/[slug]", "/market/s/[slug]", "/api/market/search",
  "/market/cart", "/market/checkout", "/api/market/cart/quote", "/api/market/checkout/session", "/api/admin/market/reservations/release",
  "/account/market-orders", "/account/market-orders/[id]", "/api/market/orders/[id]/simulate-payment",
  "/admin/market/orders", "/admin/market/orders/[id]", "/api/admin/market/orders", "/api/admin/market/orders/[id]", "/api/admin/market/orders/[id]/check", "/api/admin/market/orders/[id]/simulate", "/api/admin/market/orders/[id]/notifications",
  "/account/seller/orders", "/account/seller/orders/[id]", "/api/market/seller/orders/[id]/accept", "/api/market/seller/orders/[id]/ship", "/api/market/seller/orders/[id]/tracking",
  "/api/market/orders/[id]/received", "/api/admin/market/orders/[id]/delivered", "/api/admin/market/auto-delivery",
  "/admin/market/payouts", "/api/admin/market/payouts", "/api/admin/market/payouts/run", "/api/admin/market/holds",
  "/api/admin/market/orders/[id]/refund", "/api/market/seller/orders/[id]/cancel",
  "/api/admin/market/ledger/commission", "/api/admin/commissions/pay-all",
  "/account/seller/availability", "/api/market/seller/availability", "/api/market/seller/availability/rules", "/api/market/seller/availability/rules/[id]",
  "/api/market/seller/availability/exceptions", "/api/market/seller/availability/exceptions/[id]", "/api/market/listings/[id]/slots",
  "/admin/market/policy", "/api/admin/market/policy", "/api/admin/market/payouts/holds", "/api/admin/market/payouts/pause",
  "/admin/market/reports", "/admin/market/credentials", "/account/seller/credentials", "/api/market/listings/[id]/report", "/api/market/seller/credentials",
  "/api/admin/market/reports", "/api/admin/market/reports/[id]", "/api/admin/market/credentials", "/api/admin/market/credentials/[id]/verify", "/api/admin/market/credentials/sweep",
  "/account/market-reviews", "/account/seller/reviews", "/admin/market/reviews", "/api/market/reviews", "/api/market/reviews/[id]", "/api/market/listings/[id]/reviews",
  "/api/market/seller/reviews", "/api/market/seller/reviews/[id]/reply", "/api/market/seller/reviews/[id]/report", "/api/admin/market/reviews", "/api/admin/market/reviews/[id]/moderate",
  "/market/protection", "/market/prohibited-items", "/account/market-cases", "/account/market-cases/new", "/account/market-cases/[id]", "/account/seller/cases", "/account/seller/cases/[id]",
  "/api/market/cases", "/api/market/cases/[id]", "/api/market/cases/[id]/messages", "/api/market/cases/[id]/actions", "/api/market/seller/cases", "/api/market/seller/cases/[id]/respond", "/api/admin/market/cases/sweep",
  "/api/admin/market/bookings/remind",
  // SP-M5c
  "/admin/market/cases","/admin/market/cases/[id]","/api/admin/market/cases","/api/admin/market/cases/[id]","/api/admin/market/cases/[id]/recommend","/api/admin/market/cases/[id]/approve","/api/admin/market/cases/[id]/notes",
  // SP-M5d
  "/admin/market/chargebacks","/admin/market/chargebacks/[id]","/account/seller/chargebacks","/account/seller/chargebacks/[id]","/api/admin/market/chargebacks","/api/admin/market/chargebacks/sync","/api/admin/market/chargebacks/[id]","/api/admin/market/chargebacks/[id]/allocate","/api/admin/market/chargebacks/[id]/evidence","/api/admin/market/chargebacks/[id]/submit","/api/admin/market/chargebacks/[id]/accept","/api/admin/market/chargebacks/[id]/simulate","/api/admin/market/fraud-warnings/[id]","/api/market/seller/chargebacks/[id]/evidence",
  // SP-M5g
  "/admin/market/scorecards","/admin/market/scorecards/[sellerId]","/admin/market/overdue","/account/seller/performance","/account/seller/fees","/api/admin/market/scorecards","/api/admin/market/scorecards/run","/api/admin/market/overdue",
  // SP-M5h
  "/admin/market/launch-gate","/admin/market/drills","/api/admin/market/launch-gate","/api/admin/market/launch-gate/sign","/api/admin/market/drills","/api/admin/market/reconcile-runs",
  // SP-M4b, SP-M4c
  "/api/market/checkout/booking", "/account/bookings", "/account/bookings/[id]", "/account/seller/bookings",
  "/api/market/bookings/[id]/pay-balance", "/api/market/bookings/[id]/cancel", "/api/market/bookings/[id]/confirm", "/api/market/bookings/[id]/messages",
  "/api/market/seller/bookings/[id]/complete", "/api/market/seller/bookings/[id]/no-show", "/api/market/seller/bookings/[id]/cancel"];
const old = counts([...baseline.routes,...cartRoutes,...insightsRoutes,...marketRoutes]), current = counts(actual);
const missing = [...old].filter(([route,count]) => (current.get(route) || 0) < count).map(([route,count]) => ({route, expected:count, actual:current.get(route)||0}));
const added = [...current].filter(([route,count]) => (old.get(route) || 0) < count).map(([route,count]) => ({route, expected:old.get(route)||0, actual:count}));
const duplicate = [...current].filter(([,count]) => count > 1).map(([route,count]) => ({route,count}));
// Resolve static local destinations against the full route manifest (including dynamic patterns),
 // and report rather than silently discard candidates that require human review.
const routeMatchers = [...new Set(actual)].map(route => {
  const pattern = route.split("/").map(part => {
    if (/^\[\[\.\.\..+\]\]$/.test(part)) return "(?:.*)?";
    if (/^\[\.\.\..+\]$/.test(part)) return ".+";
    if (/^\[.+\]$/.test(part)) return "[^/]+";
    return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }).join("/");
  return new RegExp("^" + pattern + "/?$");
});
function classify(literal) {
  if (!literal || literal.startsWith("//") || !literal.startsWith("/")) return "review required";
  const pathname = literal.split(/[?#]/, 1)[0];
  if (routeMatchers.some(re => re.test(pathname))) return "route mapped";
  if (pathname === "/pricing-plans/plan-customization" || /^\/[a-z0-9]$/.test(pathname)) return "legacy redirect";
  if (pathname.startsWith("/_next/")) return "framework asset";
  const local = path.resolve(root, "public", "." + pathname);
  if (local.startsWith(path.join(root, "public") + path.sep) && fs.existsSync(local)) return "public asset";
  return "unresolved literal";
}
// Surface candidate linkage sites. Dynamic targets and delegated callbacks are intentionally not declared verified.
const references=[];
for (const dir of ['src/pages','src/components']) {
  const absolute=path.join(root,dir); if(!fs.existsSync(absolute))continue;
  for(const file of walk(absolute).filter(f=>/\.(tsx?|jsx?)$/.test(f))) {
    const source=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true);
    function record(node,kind,expr) {
      const location=source.getLineAndCharacterOfPosition(node.getStart(source));
      const literal=expr && (ts.isStringLiteral(expr)||ts.isNoSubstitutionTemplateLiteral(expr)) ? expr.text : null;
      references.push({file:path.relative(root,file),line:location.line+1,kind,literal:literal && /^(\/|#)/.test(literal) ? literal : null,status:classify(literal)});
    }
    function visit(node) {
      if(ts.isJsxAttribute(node)) {
        const name=node.name.getText(source);
        if(['href','action','onClick','onSubmit','onChange','onSelect'].includes(name)) {
          const init=node.initializer;record(node,name,init&&ts.isJsxExpression(init)?init.expression:init);
        }
      }
      if(ts.isPropertyAssignment(node)) {
        const name=node.name.getText(source).replace(/^['"]|['"]$/g,"");
        if(["href","destination","callbackUrl","action"].includes(name)) record(node,name,node.initializer);
      }
      if(ts.isCallExpression(node)) {
        const target=node.expression.getText(source);
        if(/(?:^fetch$|\.(?:push|replace|redirect)$|(?:emit|trigger|dispatch|record)(?:Automation|Application|Event|Notification))/.test(target)) record(node,target,node.arguments[0]);
      }
      ts.forEachChild(node,visit);
    }
    visit(source);
  }
}
const unresolved = references.filter(ref => ref.status === "unresolved literal");
const statuses = Object.fromEntries(counts(references.map(ref => ref.status)));
const report={baseline:baseline.commit,baselineEntries:baseline.routes.length,approvedAdditions:[...cartRoutes,...insightsRoutes,...marketRoutes],currentEntries:actual.length,missing,added,duplicate,referenceCount:references.length,statuses,unresolved,references};
const target=process.argv[2] || 'v62-route-audit.json';fs.writeFileSync(target,JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({baselineEntries:report.baselineEntries,currentEntries:report.currentEntries,missing:missing.length,added:added.length,duplicate,referenceCount:references.length,statuses,unresolved:unresolved.slice(0,60),report:target},null,2));
if(missing.length||added.length) process.exitCode=1;

