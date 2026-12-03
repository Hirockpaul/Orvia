import { describe, it, expect, beforeAll, afterAll } from "vitest";
import "dotenv/config";
import pg from "pg";
import { migrate } from "../src/migrate.js";

// Uses a throwaway schema so dev data is untouched.
const url = process.env.DATABASE_URL!;
const schema = `test_${Date.now()}`;
let pool: pg.Pool;

beforeAll(async () => {
  const admin = new pg.Pool({ connectionString: url });
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.end();
  pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema},public` });
  await migrate(pool);
});
afterAll(async () => {
  await pool.end();
  const admin = new pg.Pool({ connectionString: url });
  await admin.query(`DROP SCHEMA ${schema} CASCADE`);
  await admin.end();
});

describe("schema", () => {
  it("migrate is idempotent", async () => {
    expect(await migrate(pool)).toEqual([]);
  });

  it("rejects an invalid risk level", async () => {
    const u = await pool.query(`INSERT INTO users(email,password_hash) VALUES('a@b.c','x') RETURNING id`);
    const p = await pool.query(`INSERT INTO pcs(user_id,name) VALUES($1,'pc') RETURNING id`, [u.rows[0].id]);
    const t = await pool.query(`INSERT INTO tasks(user_id,pc_id,goal_text) VALUES($1,$2,'g') RETURNING id`, [u.rows[0].id, p.rows[0].id]);
    await expect(
      pool.query(`INSERT INTO task_steps(task_id,idx,action,risk) VALUES($1,0,'files.search','yolo')`, [t.rows[0].id]),
    ).rejects.toThrow();
  });

  it("rejects an invalid access level", async () => {
    const u = await pool.query(`INSERT INTO users(email,password_hash) VALUES('c@d.e','x') RETURNING id`);
    await expect(
      pool.query(`INSERT INTO pcs(user_id,name,access_level) VALUES($1,'pc','root')`, [u.rows[0].id]),
    ).rejects.toThrow();
  });

  it("audit_log is append-only", async () => {
    await pool.query(`INSERT INTO audit_log(actor,event) VALUES('test','hello')`);
    await expect(pool.query(`UPDATE audit_log SET event='x'`)).rejects.toThrow(/append-only/);
    await expect(pool.query(`DELETE FROM audit_log`)).rejects.toThrow(/append-only/);
  });
});
