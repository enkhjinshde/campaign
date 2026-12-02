import { Pool } from "pg";

const globalForPg = globalThis as unknown as { pgPool?: Pool };

export const pool =
  globalForPg.pgPool ?? new Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
if (process.env.NODE_ENV !== "production") globalForPg.pgPool = pool;

export type Query = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

/**
 * Owner-level query. Bypasses tenant isolation, so use it only for:
 *  - finding a tenant and checking membership before a tenant context exists
 *  - the collectors that fill the shared pool
 * Never use it to read private tables for a page.
 */
export async function adminQuery<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
  const result = await pool.query(text, params);
  return result.rows as T[];
}

/**
 * Runs `fn` as one tenant. Inside it the database only returns that tenant's
 * private rows and refuses writes to anyone else's (see db/002_rls.sql).
 * Every page and every analysis write goes through here.
 */
export async function withTenant<T>(tenantId: string, fn: (q: Query) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("set local role app_tenant");
    await client.query("select set_config('app.tenant_id', $1, true)", [tenantId]);
    const q: Query = async (text, params = []) => (await client.query(text, params)).rows;
    const out = await fn(q);
    await client.query("commit");
    return out;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
