import { defineConfig } from "vitest/config";

// Unit tests run in plain Node: the worker is called through its fetch handler
// with in-memory stand-ins for KV and D1, and outbound fetch is stubbed, so no
// test touches WHO, Turnstile or a real database.
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts", "worker/test/**/*.test.ts"],
  },
});
