import { assertE2ETarget } from "../../../scripts/preview-safety.cjs";

// Paired with global-teardown.ts: records when this run started so teardown
// can delete only what THIS run created, never pre-existing data (including
// the named qa-* fixtures, which predate any run and are never touched).
export default async function globalSetup() {
  const origin = assertE2ETarget();
  // No test may start until the actual deployment confirms it is isolated.
  const response = await fetch(origin + "/", { method: "HEAD", redirect: "manual" });
  if (!response.ok || response.headers.get("x-fno-preview") !== "isolated-development") {
    throw new Error("[e2e] Preview isolation marker missing or deployment is not accessible. No tests started.");
  }
  process.env.E2E_RUN_STARTED_AT = new Date().toISOString();
}
