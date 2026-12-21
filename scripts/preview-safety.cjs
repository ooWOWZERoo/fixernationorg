"use strict";
const { testDatabaseUrls } = require("./test-db-guard.cjs");
const HOST = /^fixernationorg-[a-z0-9-]+-johnfshaw-8504s-projects\.vercel\.app$/;
function approvedPreviewOrigin(value) {
  let url;
  try { url = new URL(value || ""); } catch { throw new Error("[preview] An explicit HTTPS Preview URL is required."); }
  if (url.protocol !== "https:" || !HOST.test(url.hostname) || url.port || url.username ||
      url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("[preview] Refusing URL outside this project's generated Vercel Preview hosts.");
  }
  return url.origin;
}
function isPreview(env = process.env) { return env.VERCEL_ENV === "preview"; }
function previewOrigin(env = process.env) {
  if (!isPreview(env)) throw new Error("[preview] Preview deployment environment required.");
  if (env.VERCEL_GIT_COMMIT_REF !== "development") {
    throw new Error("[preview] Only the development branch may use the isolated Preview environment.");
  }
  return approvedPreviewOrigin("https://" + (env.VERCEL_URL || ""));
}
function assertTestStripeKey(key) {
  if (!key || !/^(sk|rk)_test_[a-zA-Z0-9]+$/.test(key)) {
    throw new Error("[preview] A Stripe test-mode secret key is required; live keys are forbidden.");
  }
}
function checkPreview(env = process.env) {
  if (!isPreview(env)) return;
  testDatabaseUrls(env);
  const origin = previewOrigin(env);
  if (env.STRIPE_SECRET_KEY) assertTestStripeKey(env.STRIPE_SECRET_KEY);
  if (env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY && !/^pk_test_[a-zA-Z0-9]+$/.test(env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY)) {
    throw new Error("[preview] Live Stripe publishable keys are forbidden.");
  }
  for (const name of ["NEXTAUTH_URL", "AUTH_URL", "NEXTAUTH_URL_INTERNAL", "NEXT_PUBLIC_APP_URL"]) {
    if (env[name] && approvedPreviewOrigin(env[name]) !== origin) {
      throw new Error("[preview] Conflicting " + name + "; use the deployment's generated origin.");
    }
  }
  return origin;
}
function initializePreviewEnvironment(env = process.env) {
  const origin = checkPreview(env);
  if (origin) {
    env.NEXTAUTH_URL = origin;
    env.AUTH_URL = origin;
    env.NEXTAUTH_URL_INTERNAL = origin;
    env.NEXT_PUBLIC_APP_URL = origin;
  }
  return origin;
}
function assertE2ETarget(env = process.env) {
  if (env.VERCEL_ENV === "production") throw new Error("[e2e] Refusing to run in Production.");
  const origin = approvedPreviewOrigin(env.PLAYWRIGHT_BASE_URL);
  testDatabaseUrls({ DATABASE_URL: env.TEST_DATABASE_URL });
  if (env.STRIPE_SECRET_KEY) assertTestStripeKey(env.STRIPE_SECRET_KEY);
  for (const [name, value] of Object.entries(env)) {
    if (/^TEST_.*_EMAIL$/.test(name) && value && !value.endsWith("@fixernation-preview.test")) {
      throw new Error("[e2e] " + name + " must be a dedicated synthetic Preview account.");
    }
  }
  return origin;
}
module.exports = { isPreview, approvedPreviewOrigin, previewOrigin, assertTestStripeKey,
  checkPreview, initializePreviewEnvironment, assertE2ETarget };
if (require.main === module) {
  try {
    const origin = initializePreviewEnvironment();
    if (!origin) throw new Error("[preview] Preview build required.");
    process.stdout.write(origin);
  } catch (err) { console.error(err.message); process.exitCode = 1; }
}
