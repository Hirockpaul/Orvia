import "dotenv/config";
import { buildApp } from "./app.js";
import { createPool } from "./db.js";

const port = Number(process.env.PORT ?? 3100);
const host = process.env.HOST ?? "127.0.0.1";

const app = buildApp({ pool: createPool() });
app.listen({ port, host }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
