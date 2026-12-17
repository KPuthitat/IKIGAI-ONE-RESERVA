import { redirect } from "next/navigation";

// Vendors moved under INVENTA (owner 2026-12-17) — old links and bookmarks land on the new page.
export default function Moved() { redirect("/staff/inventa/vendors"); }
