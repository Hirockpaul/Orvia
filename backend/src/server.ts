import "dotenv/config";
import { buildApp } from "./app.js";
import { checkProductionConfig } from "./config.js";
import { createPool } from "./db.js";
import { migrate } from "./migrate.js";
import { recoverInterrupted } from "./executor.js";

if (process.env.NODE_ENV === "production") {
  const { errors, warnings } = checkProductionConfig(process.env);
  for (const w of warnings) console.warn(`warning: ${w}`);
  if (errors.length) {
    console.error("Refusing to start in production with an unsafe configuration:");
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
}

const port = Number(process.env.PORT ?? 3100);
const host = process.env.HOST ?? "127.0.0.1";
const pool = createPool();

// Single-instance convenience (docker compose sets it). With several servers, run `node dist/migrate-cli.js` once from a deploy step instead.
if (process.env.PALMDECK_AUTO_MIGRATE === "1") {
  const applied = await migrate(pool);
  if (applied.length) console.log(`applied migrations: ${applied.join(", ")}`);
}

// A task that was mid-step when the server stopped can never finish: mark it failed so the phone stops showing it as running.
if (process.env.PALMDECK_MULTI_INSTANCE !== "1") {
  const n = await recoverInterrupted(pool);
  if (n) console.log(`marked ${n} interrupted task(s) as failed (server restarted mid-step)`);
}

const app = buildApp({ pool });
const stop = async (signal: string) => { app.log.info(`${signal}: shutting down`); await app.close(); await pool.end(); process.exit(0); };
process.on("SIGTERM", () => void stop("SIGTERM"));
process.on("SIGINT", () => void stop("SIGINT"));
app.listen({ port, host }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
