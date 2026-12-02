import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { authConfigured, supabaseServer } from "@/lib/auth";

export const dynamic = "force-dynamic";

async function sendLink(formData: FormData) {
  "use server";
  const email = String(formData.get("email") ?? "").trim();
  if (!email) redirect("/login?error=1");
  const origin = (await headers()).get("origin") ?? "";
  const supabase = await supabaseServer();
  // Invite-only: an email that was never added in Supabase gets no account.
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: { emailRedirectTo: `${origin}/auth/callback`, shouldCreateUser: false },
  });
  redirect(error ? "/login?error=1" : "/login?sent=1");
}

export default async function Login({ searchParams }: { searchParams: Promise<{ sent?: string; error?: string }> }) {
  const { sent, error } = await searchParams;
  return (
    <main className="page">
      <div className="form card">
        <p className="eyebrow">Campaign Listening</p>
        <h1 style={{ fontSize: 24, marginTop: 6 }}>Sign in</h1>
        {!authConfigured ? (
          <p className="lede">
            Sign-in is not set up. Add the Supabase keys to the environment, or set DEV_USER_ID for local development.
          </p>
        ) : sent ? (
          <p className="lede">Check your email for a sign-in link.</p>
        ) : (
          <form action={sendLink}>
            <input type="email" name="email" placeholder="you@example.com" autoComplete="email" required />
            <button className="btn" type="submit">Email me a sign-in link</button>
            {error && <p className="reading">That did not work. Check the address, or ask to be invited.</p>}
          </form>
        )}
      </div>
    </main>
  );
}
