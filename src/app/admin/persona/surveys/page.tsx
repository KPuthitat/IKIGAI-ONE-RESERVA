import type { Metadata } from "next";
import { requireAdmin } from "@/lib/auth";
import Client from "./Client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "แบบสำรวจ · NOKHOOK OS" };

export default function SurveysAdminPage() {
  requireAdmin();
  return <Client />;
}
