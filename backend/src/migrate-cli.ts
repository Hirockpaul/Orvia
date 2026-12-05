// Compiled twin of scripts/migrate.ts for the production image (which has no tsx): `node dist/migrate-cli.js`, run from the app folder.
import { createPool } from "./db.js";
import { migrate } from "./migrate.js";

const pool = createPool();
const applied = await migrate(pool);
console.log(applied.length ? `applied: ${applied.join(", ")}` : "up to date");
await pool.end();
