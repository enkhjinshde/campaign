import { NextResponse } from "next/server";
import { authConfigured, supabaseServer } from "@/lib/auth";

export async function POST(req: Request) {
  if (authConfigured) {
    const supabase = await supabaseServer();
    await supabase.auth.signOut();
  }
  return NextResponse.redirect(new URL("/login", new URL(req.url).origin), { status: 303 });
}
