import type { Metadata } from "next";
import Link from "next/link";
import { requirePermission } from "@/lib/auth";
import { compareBranches } from "@/lib/branch-compare";
import { comparableBranches, parsePeriod } from "@/lib/compare-access";
import { listNotes } from "@/lib/branch-compare-notes";
import CompareClient from "./CompareClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ANALYTICA · เทียบสองสาขา" };

// ANALYTICA · เทียบสองสาขา ซ้าย-ขวา ทีละพารามิเตอร์ (owner 2026-12-07): ช่วงเวลาเดียวกัน (เดือนหรือสัปดาห์) ให้ทั้งสองสาขา,
// ไฮไลต์ความต่างที่สำคัญอัตโนมัติ, จดบทเรียนต่อพารามิเตอร์ และส่งสรุปเข้ากลุ่ม LINE HOD.
export default function ComparePage({ searchParams }: { searchParams: { a?: string; b?: string; p?: string; m?: string; d?: string } }) {
  const user = requirePermission("reporta.manage");
  const branches = comparableBranches(user);
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const { period, key } = parsePeriod({ p: searchParams.p, m: searchParams.m, d: searchParams.d }, today);

  const ids = new Set(branches.map((b) => b.id));
  const wantA = Number(searchParams.a), wantB = Number(searchParams.b);
  const a = ids.has(wantA) ? wantA : (user.activeBranchId && ids.has(user.activeBranchId) ? user.activeBranchId : branches[0]?.id);
  const b = ids.has(wantB) && wantB !== a ? wantB : branches.find((x) => x.id !== a)?.id;

  return (
    <div className="space-y-4">
      <div>
        <Link href="/admin/reporta" className="text-sm text-slate-500 hover:text-brand">← กลับ ANALYTICA</Link>
        <h1 className="text-2xl font-bold text-slate-800 mt-1">Branch comparison · lessons learned เทียบสองสาขา · ถอดบทเรียน</h1>
        <p className="text-sm text-slate-500">เลือกสองสาขาและช่วงเวลาเดียวกัน ดูซ้าย–ขวาทีละพารามิเตอร์ ระบบไฮไลต์ความต่างที่ควรคุยให้ แล้วจดบทเรียนไว้ที่แต่ละหัวข้อ</p>
      </div>
      {branches.length < 2 || a == null || b == null ? (
        <div className="card text-sm text-slate-500">ต้องมีอย่างน้อยสองสาขาที่คุณเข้าถึงได้จึงจะเทียบได้</div>
      ) : (
        <CompareClient key={`${a}-${b}-${period.kind}-${key}`}
          branches={branches} a={a} b={b} kind={period.kind} periodKey={key}
          initial={compareBranches(branches.find((x) => x.id === a)!, branches.find((x) => x.id === b)!, period, today)}
          initialNotes={listNotes({ a, b, kind: period.kind, key })}
        />
      )}
    </div>
  );
}
