import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { adminQuery } from "./db";

export type SessionUser = { id: string; email: string };
export type Tenant = { id: string; slug: string; name: string };
export type Role = "owner" | "analyst" | "viewer";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
export const authConfigured = Boolean(supabaseUrl && supabaseKey);

export async function supabaseServer() {
  const store = await cookies();
  return createServerClient(supabaseUrl!, supabaseKey!, {
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list: { name: string; value: string; options: CookieOptions }[]) => {
        try {
          for (const { name, value, options } of list) store.set(name, value, options);
        } catch {
          // Called from a server component: cookies are read-only there.
        }
      },
    },
  });
}

export async function getUser(): Promise<SessionUser | null> {
  if (authConfigured) {
    const supabase = await supabaseServer();
    const { data } = await supabase.auth.getUser();
    return data.user ? { id: data.user.id, email: data.user.email ?? "" } : null;
  }
  // Local development without Supabase. Never active in production.
  if (process.env.NODE_ENV !== "production" && process.env.DEV_USER_ID) {
    return { id: process.env.DEV_USER_ID, email: `${process.env.DEV_USER_ID}@example.com` };
  }
  return null;
}

export async function tenantsForUser(userId: string): Promise<Tenant[]> {
  return adminQuery<Tenant>(
    `select t.id, t.slug, t.name from membership m join tenant t on t.id = m.tenant_id
     where m.user_id = $1 order by t.name`,
    [userId],
  );
}

/**
 * Gate for every tenant page. A signed-in user who is not a member gets the
 * same 404 as a tenant that does not exist, so tenant names do not leak.
 */
export async function requireTenant(slug: string): Promise<{ tenant: Tenant; user: SessionUser; role: Role }> {
  const user = await getUser();
  if (!user) redirect("/login");
  const rows = await adminQuery<Tenant & { role: Role }>(
    `select t.id, t.slug, t.name, m.role from tenant t
     join membership m on m.tenant_id = t.id and m.user_id = $2
     where t.slug = $1`,
    [slug, user.id],
  );
  if (rows.length === 0) notFound();
  const { role, ...tenant } = rows[0];
  return { tenant, user, role };
}
