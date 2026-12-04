import { NextResponse } from "next/server";
import { getSessionUser, setActiveBranch, userHasBranch } from "@/lib/auth";
import { publicBaseUrl } from "@/lib/line-login";
import { safeInternalPath } from "@/lib/safe-path";

// GET /go?branch=<id>&to=/admin/… — the link behind the buttons of a LINE card about ONE branch (owner 2026-12-03).
// Signed in → switch the session to that branch (only when the person belongs to it) and open the page; not signed in →
// log in first and come back here. Without it a card about branch A opened on whatever branch the admin last used,
// usually an empty page.

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const base = publicBaseUrl() || url.origin;
  const to = safeInternalPath(url.searchParams.get("to"));
  const branchId = Number(url.searchParams.get("branch"));
  if (!to) return NextResponse.redirect(`${base}/admin`);

  const user = getSessionUser();
  if (!user) {
    const back = `/go?branch=${Number.isInteger(branchId) && branchId > 0 ? branchId : ""}&to=${encodeURIComponent(to)}`;
    return NextResponse.redirect(`${base}/login?next=${encodeURIComponent(back)}`);
  }
  if (Number.isInteger(branchId) && branchId > 0 && branchId !== user.activeBranchId) {
    if (!userHasBranch(user, branchId) || !setActiveBranch(branchId)) {
      // not a member of that branch → open the page on their own branch and say so
      return NextResponse.redirect(`${base}/admin?error=forbidden_branch`);
    }
  }
  return NextResponse.redirect(`${base}${to}`);
}
