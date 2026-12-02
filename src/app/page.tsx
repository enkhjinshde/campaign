import Link from "next/link";
import { redirect } from "next/navigation";
import { getUser, tenantsForUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

export default async function Home() {
  const user = await getUser();
  if (!user) redirect("/login");

  const tenants = await tenantsForUser(user.id);
  if (tenants.length === 1) redirect(`/t/${tenants[0].slug}`);

  return (
    <main className="page">
      <p className="eyebrow">Campaign Listening</p>
      <h1>Your workspaces</h1>
      {tenants.length === 0 ? (
        <p className="lede">This account has not been added to a campaign workspace yet.</p>
      ) : (
        <div className="grid cards">
          {tenants.map((t) => (
            <Link key={t.id} href={`/t/${t.slug}`} className="card leader">
              <span className="eyebrow">Workspace</span>
              <div className="who">{t.name}</div>
            </Link>
          ))}
        </div>
      )}
    </main>
  );
}
