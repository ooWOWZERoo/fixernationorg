import { defineConfig } from "@neon/config/v1";

export default defineConfig({
  auth: false,
  functions: {
    nightly: { name: "Nightly report", source: "./neon-functions/nightly-report.ts" },
  },
  triggers: {
    "nightly-report": {
      type: "schedule",
      function: "nightly",
      cron: "0 7 * * *", // 07:00 UTC daily
    },
  },
  // Branch policy: per-branch tuning
  branch: (branch) => {
    if (branch.isDefault) return {};
    if (!branch.exists) return { ttl: "7d" };
    return {};
  },
});
