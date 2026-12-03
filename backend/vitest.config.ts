import { defineConfig } from "vitest/config";
// Password hashing (scrypt) is deliberately slow, and several test files hash in parallel: give slow or busy machines room.
export default defineConfig({ test: { testTimeout: 20_000, hookTimeout: 30_000 } });
