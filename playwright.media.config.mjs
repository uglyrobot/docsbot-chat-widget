import { defineConfig } from "@playwright/test";
const baseURL = process.env.WIDGET_TEST_URL || "http://127.0.0.1:3128";
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(baseURL).hostname)) {
  throw new Error("The media fixture requires a local widget server");
}
export default defineConfig({
  testDir: "./tests/accessibility",
  testMatch: "widget.media.spec.mjs",
  use: {
    baseURL,
    launchOptions: process.env.WIDGET_TEST_CHROME ? { executablePath: process.env.WIDGET_TEST_CHROME } : undefined,
  },
});
