// Test helper (not a test: the name does not match *.test.mjs).
// Transpiles a TypeScript file and the relative modules it imports into a temp
// directory and imports the result. Only relative imports and "zod" are
// resolved, so the files under test must not use the "@/" alias or touch the
// database.
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import ts from "typescript";

const root = path.resolve(new URL("../..", import.meta.url).pathname);
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "market-unit-"));
const compiled = new Map();

function resolveSource(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  for (const candidate of [base + ".ts", base + ".tsx", path.join(base, "index.ts")]) if (fs.existsSync(candidate)) return candidate;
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

/**
 * Loads server code that uses "@/" imports, such as an API route or a page, with some
 * modules replaced: stubs maps "@/lib/db" or a package name to a fake module.
 * Everything else is the real code. Each call gets fresh modules.
 */
export function loadServer(relativeToRepo, stubs) {
  const nodeRequire = createRequire(path.join(root, "package.json"));
  const modules = new Map();
  const load = (abs) => {
    if (modules.has(abs)) return modules.get(abs).exports;
    const mod = { exports: {} };
    modules.set(abs, mod);
    const code = ts.transpileModule(fs.readFileSync(abs, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX } }).outputText;
    const requireFrom = (spec) => {
      if (Object.hasOwn(stubs, spec)) return stubs[spec];
      if (!spec.startsWith("@/") && !spec.startsWith(".")) return nodeRequire(spec);
      const target = spec.startsWith("@/") ? path.join(root, "src", spec.slice(2)) : path.resolve(path.dirname(abs), spec);
      const alias = "@/" + path.relative(path.join(root, "src"), target).split(path.sep).join("/");
      if (Object.hasOwn(stubs, alias)) return stubs[alias];
      return target.endsWith(".cjs") ? nodeRequire(target) : load(resolveSource(abs, target));
    };
    new Function("require", "module", "exports", code)(requireFrom, mod, mod.exports);
    return mod.exports;
  };
  return load(path.join(root, relativeToRepo));
}

process.on("exit", () => fs.rmSync(outDir, { recursive: true, force: true }));
