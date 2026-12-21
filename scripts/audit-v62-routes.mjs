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
const old = counts(baseline.routes), current = counts(actual);
const missing = [...old].filter(([route,count]) => (current.get(route) || 0) < count).map(([route,count]) => ({route, expected:count, actual:current.get(route)||0}));
const added = [...current].filter(([route,count]) => (old.get(route) || 0) < count).map(([route,count]) => ({route, expected:old.get(route)||0, actual:count}));
const duplicate = [...current].filter(([,count]) => count > 1).map(([route,count]) => ({route,count}));
// Surface candidate linkage sites. Dynamic targets and delegated callbacks are intentionally not declared verified.
const references=[];
for (const dir of ['src/pages','src/components']) {
  const absolute=path.join(root,dir); if(!fs.existsSync(absolute))continue;
  for(const file of walk(absolute).filter(f=>/\.(tsx?|jsx?)$/.test(f))) {
    const source=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true);
    function record(node,kind,expr) {
      const location=source.getLineAndCharacterOfPosition(node.getStart(source));
      const literal=expr && (ts.isStringLiteral(expr)||ts.isNoSubstitutionTemplateLiteral(expr)) ? expr.text : null;
      references.push({file:path.relative(root,file),line:location.line+1,kind,literal:literal && /^(\/|#)/.test(literal) ? literal : null,status:'review required'});
    }
    function visit(node) {
      if(ts.isJsxAttribute(node)) {
        const name=node.name.getText(source);
        if(['href','action','onClick','onSubmit','onChange','onSelect'].includes(name)) {
          const init=node.initializer;record(node,name,init&&ts.isJsxExpression(init)?init.expression:init);
        }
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
const report={baseline:baseline.commit,baselineEntries:baseline.routes.length,currentEntries:actual.length,missing,added,duplicate,referenceCount:references.length,references};
const target=process.argv[2] || 'v62-route-audit.json';fs.writeFileSync(target,JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({baselineEntries:report.baselineEntries,currentEntries:report.currentEntries,missing:missing.length,added:added.length,duplicate,referenceCount:references.length,report:target},null,2));
if(missing.length||added.length) process.exitCode=1;
