import { defineConfig } from "@playwright/test";
import base from "./playwright.config.ts";

export default defineConfig({
  ...base,
  testMatch: "team-read.spec.ts",
  globalSetup: undefined,
  timeout: 180000,
});
