// Test helper (not a test: the name does not match *.test.mjs).
// Transpiles a TypeScript file and the relative modules it imports into a temp
// directory and imports the result. Only relative imports and "zod" are
// resolved, so the files under test must not use the "@/" alias or touch the
// database.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";

const root = path.resolve(new URL("../..", import.meta.url).pathname);
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "market-unit-"));
const compiled = new Map();

function resolveSource(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  for (const candidate of [base + ".ts", path.join(base, "index.ts")]) if (fs.existsSync(candidate)) return candidate;
  throw new Error("Cannot resolve " + spec + " from " + fromFile);
}

function compile(abs) {
  if (compiled.has(abs)) return compiled.get(abs);
  const outFile = path.join(outDir, path.relative(root, abs).replace(/\.ts$/, ".mjs"));
  compiled.set(abs, outFile);
  let code = ts.transpileModule(fs.readFileSync(abs, "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText;
  code = code.replace(/((?:from|import)\s*["'])(\.{1,2}\/[^"']+)(["'])/g, (_m, a, spec, b) => {
    const target = compile(resolveSource(abs, spec));
    let rel = path.relative(path.dirname(outFile), target).split(path.sep).join("/");
    if (!rel.startsWith(".")) rel = "./" + rel;
    return a + rel + b;
  });
  // The temp directory has no node_modules, so point zod at the project's copy.
  code = code.replace(/(from\s*["'])zod(["'])/g, (_m, a, b) => a + import.meta.resolve("zod") + b);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, code);
  return outFile;
}

export async function loadTs(relativeToRepo) {
  const out = compile(path.join(root, relativeToRepo));
  return import("file://" + out);
}

process.on("exit", () => fs.rmSync(outDir, { recursive: true, force: true }));
