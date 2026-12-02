// Adds (or updates) the people of a race and a workspace that tracks all of them
// as public comparisons. Safe to run again after editing the file.
//   npm run race:add -- db/races/president-2027.json [user-id]
// user-id gets owner access to the workspace (default: DEV_USER_ID).
// Your own clients get their own workspace with their candidate as `subject`.
import { readFileSync } from "node:fs";
import pg from "pg";

const file = process.argv[2];
if (!file) throw new Error("usage: npm run race:add -- <race.json> [user-id]");
const userId = process.argv[3] ?? process.env.DEV_USER_ID;
const race = JSON.parse(readFileSync(file, "utf8"));

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  await client.query("begin");

  const people = [];
  for (const p of race.people) {
    const found = await client.query("select id from person where name_mn = $1", [p.name_mn]);
    const fields = [p.name_en, p.aliases ?? [], p.party ?? null];
    const { rows } = found.rows[0]
      ? await client.query(
          "update person set name_en = $1, aliases = $2, party = $3 where id = $4 returning id",
          [...fields, found.rows[0].id],
        )
      : await client.query(
          "insert into person (name_mn, name_en, aliases, party) values ($1, $2, $3, $4) returning id",
          [p.name_mn, ...fields],
        );
    people.push({ ...p, id: rows[0].id, isNew: !found.rows[0] });
  }

  const { rows: [tenant] } = await client.query(
    `insert into tenant (slug, name) values ($1, $2)
     on conflict (slug) do update set name = excluded.name returning id`,
    [race.tenant.slug, race.tenant.name],
  );
  for (const p of people) {
    await client.query(
      `insert into tracked_person (tenant_id, person_id, role) values ($1, $2, 'opponent')
       on conflict (tenant_id, person_id) do nothing`,
      [tenant.id, p.id],
    );
  }
  if (userId) {
    await client.query(
      `insert into membership (tenant_id, user_id, email, role) values ($1, $2, $3, 'owner')
       on conflict (tenant_id, user_id) do nothing`,
      [tenant.id, userId, `${userId}@example.com`],
    );
  }

  await client.query("commit");
  const added = people.filter((p) => p.isNew).length;
  console.log(`${race.tenant.slug}: ${people.length} people (${added} new, ${people.length - added} updated)` +
    (userId ? `, owner ${userId}` : ", no owner added"));
} catch (err) {
  await client.query("rollback");
  throw err;
} finally {
  await client.end();
}
