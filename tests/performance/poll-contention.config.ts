import { defineConfig } from "@playwright/test";
import base from "./playwright.config.ts";

if (!base.webServer || Array.isArray(base.webServer)) throw new Error("Expected one CI app");
const appUrl = new URL(process.env["DATABASE_URL"] ?? "https://invalid");
appUrl.searchParams.set("application_name", "ghostmanual-poll-app");
export default defineConfig({
  ...base,
  testMatch: "poll-contention.spec.ts",
  webServer: {
    ...base.webServer,
    env: { ...base.webServer.env, DATABASE_URL: appUrl.toString() },
  },
});
