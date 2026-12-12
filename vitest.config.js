import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
// The sync relay's tests swap Vercel Blob for an in-memory fake.
export default defineConfig({
  test: { include: ["tests/**/*.test.js"] },
  resolve: { alias: { "@vercel/blob": fileURLToPath(new URL("./tests/fakes/blob.js", import.meta.url)) } }
});
