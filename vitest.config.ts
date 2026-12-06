import { defineConfig } from "vitest/config";

// Runs only the oracle files; the rest of the suite runs on `bun test`.
export default defineConfig({
	test: { include: ["oracles/**/*.oracle.ts"] },
});
