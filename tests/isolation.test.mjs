// Proves one tenant cannot read or change another tenant's private data.
// Run after seeding: npm run test:isolation   (exits 1 on any failure; run it on every deploy)
import pg from "pg";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
let failed = 0;

function check(name, ok, detail = "") {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  (" + detail + ")" : ""}`);
}

// Same steps as withTenant() in src/lib/db.ts. Always rolls back.
async function asTenant(tenantId, fn) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("set local role app_tenant");
    if (tenantId) await client.query("select set_config('app.tenant_id', $1, true)", [tenantId]);
    return await fn(client);
  } finally {
    await client.query("rollback").catch(() => {});
    client.release();
  }
}

async function denied(client, sql, params) {
  await client.query("savepoint s");
  try {
    await client.query(sql, params);
    await client.query("release savepoint s");
    return false;
  } catch {
    await client.query("rollback to savepoint s");
    return true;
  }
}

const tenants = (await pool.query("select id, slug from tenant order by slug")).rows;
if (tenants.length < 2) {
  console.error("Need at least two tenants. Run: npm run db:seed");
  process.exit(1);
}
const [a, b] = tenants;
const subjectOf = async (t) =>
  (await pool.query("select person_id from tracked_person where tenant_id = $1 and role = 'subject'", [t.id])).rows[0]
    .person_id;
const opponentOf = async (t) =>
  (await pool.query("select person_id from tracked_person where tenant_id = $1 and role = 'opponent' limit 1", [t.id]))
    .rows[0].person_id;
const aSubject = await subjectOf(a);
const aOpponent = await opponentOf(a);
const bRumours = (await pool.query("select count(*)::int n from rumour where tenant_id = $1", [b.id])).rows[0].n;

for (const table of ["tracked_person", "rumour", "advice_note", "analysis_run", "membership"]) {
  const rows = await asTenant(a.id, (c) => c.query(`select tenant_id from ${table}`).then((r) => r.rows));
  check(
    `${a.slug} sees only its own rows in ${table}`,
    rows.length > 0 && rows.every((r) => r.tenant_id === a.id),
    `${rows.length} rows`,
  );
}

await asTenant(a.id, async (c) => {
  const other = await c.query("select 1 from rumour where tenant_id = $1", [b.id]);
  check(`${a.slug} cannot read ${b.slug}'s rumours by asking for them`, other.rowCount === 0);

  const list = await c.query("select slug from tenant");
  check(`${a.slug} sees only its own tenant record`, list.rowCount === 1 && list.rows[0].slug === a.slug);

  const upd = await c.query("update rumour set claim = 'changed' where tenant_id = $1", [b.id]);
  check(`${a.slug} cannot change ${b.slug}'s rumours`, upd.rowCount === 0);

  const del = await c.query("delete from advice_note where tenant_id = $1", [b.id]);
  check(`${a.slug} cannot delete ${b.slug}'s advice`, del.rowCount === 0);

  check(
    `${a.slug} cannot insert a rumour into ${b.slug}`,
    await denied(c, "insert into rumour (tenant_id, person_id, claim) values ($1, $2, 'x')", [b.id, aSubject]),
  );
  check(
    `${a.slug} cannot move its own rumour into ${b.slug}`,
    await denied(c, "update rumour set tenant_id = $1", [b.id]),
  );
  check(
    `${a.slug} cannot write the shared pool`,
    await denied(c, "insert into person (name_mn, name_en) values ('x', 'x')"),
  );
  check(
    `${a.slug} cannot add itself to another tenant`,
    await denied(c, "insert into membership (tenant_id, user_id, email) values ($1, 'u', 'u@example.com')", [b.id]),
  );
  check(
    "deep analysis cannot be stored about an opponent",
    await denied(c, "insert into rumour (tenant_id, person_id, claim) values ($1, $2, 'x')", [a.id, aOpponent]),
  );

  const ok = await c.query("insert into rumour (tenant_id, person_id, claim) values ($1, $2, 'ok') returning id", [
    a.id,
    aSubject,
  ]);
  check(`${a.slug} can still write its own rumour`, ok.rowCount === 1);

  const pool_ = await c.query("select count(*)::int n from person");
  check(`${a.slug} can read the shared pool`, pool_.rows[0].n > 0, `${pool_.rows[0].n} people`);
});

const none = await asTenant(null, (c) => c.query("select 1 from rumour").then((r) => r.rowCount));
check("no tenant set means no private rows", none === 0);

const after = (await pool.query("select count(*)::int n from rumour where tenant_id = $1", [b.id])).rows[0].n;
check(`${b.slug}'s data is unchanged after the attempts`, after === bRumours, `${after} rumours`);

await pool.end();
console.log(failed ? `\n${failed} check(s) failed` : "\nAll isolation checks passed");
process.exit(failed ? 1 : 0);
