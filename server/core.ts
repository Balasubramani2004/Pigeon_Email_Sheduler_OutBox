import "dotenv/config";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { Queue } from "bullmq";
import { Client } from "@elastic/elasticsearch";
import { z } from "zod";

export const env = process.env;
export const positive = (value: string | undefined, fallback: number) =>
  z.coerce
    .number()
    .int()
    .positive()
    .max(2147483647)
    .parse(value ?? fallback);
export const cap = positive(env.MAX_EMAILS_PER_HOUR, 200);
export const gap = positive(env.MIN_DELAY_MS, 2000);
export const senders = z
  .array(
    z.object({
      name: z.string().min(1),
      user: z.string().email(),
      pass: z.string().min(1),
    }),
  )
  .nonempty()
  .parse(JSON.parse(env.SENDERS || "[]"));
export const db = new pg.Pool({ connectionString: env.DATABASE_URL });
export async function transaction<T>(
  fn: (client: pg.PoolClient) => Promise<T>,
) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
export async function migrate() {
  const sql = await readFile(new URL("./schema.sql", import.meta.url), "utf8");
  await transaction(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(843220)");
    await c.query(
      "CREATE TABLE IF NOT EXISTS schema_versions (version integer PRIMARY KEY)",
    );
    const applied = await c.query(
      "INSERT INTO schema_versions VALUES(2) ON CONFLICT DO NOTHING RETURNING version",
    );
    if (applied.rowCount) await c.query(sql);
  });
}
export const connection = {
  host: env.REDIS_HOST || "localhost",
  port: positive(env.REDIS_PORT, 6379),
};
export const queue = new Queue(env.QUEUE_NAME || "deliveries", { connection });
export const search = new Client({
  node: env.ELASTIC_URL || "http://localhost:9200",
  requestTimeout: 5000,
});
export const index = env.SEARCH_INDEX || "scheduled-emails-v1";
export async function ensureIndex() {
  if (await search.indices.exists({ index })) return;
  try {
    await search.indices.create({
      index,
      mappings: {
        properties: {
          owner: { type: "keyword" },
          status: { type: "keyword" },
          recipient: { type: "text" },
          subject: { type: "text" },
          body: { type: "text" },
          due: { type: "date" },
          finished: { type: "date" },
        },
      },
    });
  } catch (e) {
    if (!(await search.indices.exists({ index }))) throw e;
  }
}
