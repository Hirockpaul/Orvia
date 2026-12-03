import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import pg from "pg";
import { migrate } from "../src/migrate.js";
import { pairMessage, wsMessage } from "../src/deviceauth.js";

export function newDevice() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return { privateKey, publicKeyB64: publicKey.export({ type: "spki", format: "der" }).toString("base64") };
}
export const sig = (key: KeyObject, msg: string) =>
  sign("sha256", Buffer.from(msg), { key, dsaEncoding: "ieee-p1363" }).toString("base64");
export const now = () => Math.floor(Date.now() / 1000);
export const signPair = (key: KeyObject, id: string, action: "poll" | "allow" | "deny", ts = now(), level = "") =>
  ({ ts, sig: sig(key, pairMessage(id, action, ts, level)) });
export const signWs = (key: KeyObject, pcId: string, ts = now()) => ({ ts, sig: sig(key, wsMessage(pcId, ts)) });

export async function makeSchema(name: string) {
  const url = process.env.DATABASE_URL!;
  const schema = `test_${Date.now()}_${name}`;
  const admin = new pg.Pool({ connectionString: url });
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.end();
  const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema},public` });
  await migrate(pool);
  const drop = async () => {
    await pool.end();
    const a = new pg.Pool({ connectionString: url });
    await a.query(`DROP SCHEMA ${schema} CASCADE`);
    await a.end();
  };
  return { pool, drop };
}
