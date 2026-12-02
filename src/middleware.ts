import { NextResponse, type NextRequest } from "next/server";

// Tenant subdomains: demo-a.yourapp.mn/anything is served by /t/demo-a/anything.
// With ROOT_DOMAIN unset the app runs in path mode and this does nothing.
// This only picks the route. Access is decided by requireTenant() and the database.
export function middleware(req: NextRequest) {
  const root = process.env.ROOT_DOMAIN;
  if (!root) return NextResponse.next();

  const host = (req.headers.get("host") ?? "").split(":")[0].toLowerCase();
  if (!host.endsWith(`.${root}`)) return NextResponse.next();

  const sub = host.slice(0, -(root.length + 1));
  if (!sub || sub === "www" || !/^[a-z0-9-]+$/.test(sub)) return NextResponse.next();

  const url = req.nextUrl.clone();
  const { pathname } = url;

  if (pathname.startsWith("/t/")) {
    // On a tenant subdomain, links to another tenant's path go nowhere.
    const target = pathname.split("/")[2];
    if (target !== sub) {
      url.pathname = `/t/${sub}`;
      return NextResponse.redirect(url);
    }
    return NextResponse.next();
  }

  url.pathname = `/t/${sub}${pathname === "/" ? "" : pathname}`;
  return NextResponse.rewrite(url);
}

export const config = {
  matcher: ["/((?!api|auth|login|_next|favicon.ico).*)"],
};
