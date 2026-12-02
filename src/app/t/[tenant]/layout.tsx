import Link from "next/link";
import { requireTenant } from "@/lib/auth";

export const dynamic = "force-dynamic";

export default async function TenantLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ tenant: string }>;
}) {
  const { tenant: slug } = await params;
  const { tenant, user } = await requireTenant(slug);

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <Link href={`/t/${tenant.slug}`} className="brand">
            <span className="brand-mark" />
            Listening
          </Link>
          <span className="tenant-name">{tenant.name}</span>
          <nav className="nav">
            <Link href={`/t/${tenant.slug}`}>Overview</Link>
            <Link href={`/t/${tenant.slug}/stories`}>Stories</Link>
            <Link href={`/t/${tenant.slug}/accounts`}>Accounts</Link>
          </nav>
          <span className="spacer" />
          <span className="user">{user.email}</span>
          <form action="/auth/signout" method="post">
            <button className="linkbtn" type="submit">Sign out</button>
          </form>
        </div>
      </header>
      <main className="page">{children}</main>
    </>
  );
}
