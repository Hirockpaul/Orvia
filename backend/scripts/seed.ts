import "dotenv/config";
import { createPool } from "../src/db.js";

// DEV ONLY: dummy data. password_hash is a placeholder; real hashing arrives in step 1.3.
const pool = createPool();
const u = await pool.query(
  `INSERT INTO users(email, password_hash) VALUES ('demo@palmdeck.dev', 'PLACEHOLDER_NOT_A_REAL_HASH')
   ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING id`);
await pool.query(
  `INSERT INTO pcs(user_id, name, access_level) SELECT $1, 'Test VM', 'standard'
   WHERE NOT EXISTS (SELECT 1 FROM pcs WHERE user_id = $1 AND name = 'Test VM')`, [u.rows[0].id]);
console.log("seeded demo user + Test VM");
await pool.end();
