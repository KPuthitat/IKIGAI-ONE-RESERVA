"use client";

import { createContext, useContext, useState, useMemo, useTransition } from "react";
import { useRouter } from "next/navigation";
import { apiUrl } from "@/lib/url";
import { nameWithPrefix } from "@/lib/name";
import Link from "next/link";
import { buildOrgForest, descendantsOf, type OrgTreeNode } from "@/lib/org-chart-tree";
import { departmentTone, DEPARTMENTS } from "@/lib/org-vocab";
import StaffAvatar from "@/app/components/StaffAvatar";

export type OrgPlacementLite = {
  nodeId: number; userId: number; displayName: string; titlePrefix: string | null; nickname: string | null;
  jobTitle: string | null; role: string; department: string | null; sortOrder: number; parentNodeIds: number[]; photo?: string | null;
};
export type OrgIssueLite = { userId: number; name: string; kind: string; text: string };
export type AutoChartLite = {
  placements: OrgPlacementLite[];
  issues: OrgIssueLite[];
  counts: Array<{ department: string | null; label: string; count: number }>;
  tier1: number[]; tier2: number[];
};
export type OrgBranchData = {
  id: number; name: string;
  placements: OrgPlacementLite[];
  candidates: Array<{ userId: number; displayName: string; titlePrefix: string | null; nickname: string | null; jobTitle: string | null; photo?: string | null }>;
  departments: string[];
  auto: AutoChartLite;
};

const DEPT_COLORS = [
  "bg-sky-100 text-sky-800 border-sky-200", "bg-emerald-100 text-emerald-800 border-emerald-200",
  "bg-violet-100 text-violet-800 border-violet-200", "bg-amber-100 text-amber-800 border-amber-200",
  "bg-rose-100 text-rose-800 border-rose-200", "bg-teal-100 text-teal-800 border-teal-200"
];
function deptColor(dep: string): string {
  const known = DEPARTMENTS.find((d) => d.labelTh === dep);
  if (known) return departmentTone(known.key);
  let h = 0;
  for (let i = 0; i < dep.length; i++) h = (h * 31 + dep.charCodeAt(i)) >>> 0;
  return DEPT_COLORS[h % DEPT_COLORS.length];
}
function personName(m: { titlePrefix: string | null; displayName: string; nickname: string | null }): string {
  const base = nameWithPrefix(m.titlePrefix, m.displayName);
  return m.nickname?.trim() ? `${base} (${m.nickname.trim()})` : base;
}

/** Drawing the chart by hand (owner 2026-12-17): pick up a box (drag it, or tap it) and put it under a boss / at the top; the same for people not yet on the chart. */
type Picked = { kind: "node" | "user"; id: number; branchId: number };
type Draw = { sel: Picked | null; targets: Set<number>; onNode: (nodeId: number) => void; onDrop: (payload: string, targetNodeId: number | null) => void };
const DrawCtx = createContext<Draw | null>(null);
const parsePayload = (t: string): { kind: "node" | "user"; id: number } | null => {
  const m = /^(node|user):(\d+)$/.exec(t);
  return m ? { kind: m[1] as "node" | "user", id: Number(m[2]) } : null;
};

/** Who may be picked as a boss: only the tier 1 (หัวหน้างาน) and tier 2 (ผู้บริหาร) of this branch,
 *  one entry per person (their first box), so the list is short and never repeats a name. */
function managerOptions(branch: OrgBranchData, excludeNodeIds: Set<number> = new Set()): Array<{ nodeId: number; label: string }> {
  const t2 = new Set(branch.auto.tier2), t1 = new Set(branch.auto.tier1);
  // A person is excluded as a whole when any of their boxes is excluded (own box, below them, already a boss).
  const seen = new Set<number>(branch.placements.filter((p) => excludeNodeIds.has(p.nodeId)).map((p) => p.userId));
  const out: Array<{ nodeId: number; label: string }> = [];
  for (const p of branch.placements) {
    if (!t1.has(p.userId) && !t2.has(p.userId)) continue;
    if (seen.has(p.userId)) continue;
    seen.add(p.userId);
    out.push({ nodeId: p.nodeId, label: `${personName(p)} · ${t2.has(p.userId) ? "ผู้บริหาร" : "หัวหน้างาน"}` });
  }
  return out;
}

export default function OrgChartClient({
  companyName, activeBranchId, branches
}: { companyName: string | null; activeBranchId: number; branches: OrgBranchData[] }) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const multiBranch = branches.length > 1;
  // "auto" = derived from the chain of command (default); "manual" = the hand-drawn chart.
  const [mode, setMode] = useState<"auto" | "manual">("auto");
  const [tab, setTab] = useState<string>(multiBranch ? "company" : String(branches[0]?.id ?? activeBranchId));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ branchId: number; nodeId: number } | null>(null);
  const [nonce, setNonce] = useState(0);
  // Add-member form (per branch).
  const [addFor, setAddFor] = useState<number | null>(null);
  const [addUser, setAddUser] = useState<string>("");
  const [addParent, setAddParent] = useState<string>("");
  const [sel, setSel] = useState<Picked | null>(null);   // what is picked up for moving / placing

  const errMap: Record<string, string> = {
    self: "ตั้งตัวเองเป็นหัวหน้าตัวเองไม่ได้",
    cycle: "ตั้งไม่ได้ — จะเกิดวงจร (กล่องนี้เป็นหัวหน้าของสายที่อยู่ใต้เขาอยู่แล้ว)",
    manager_not_on_chart: "หัวหน้าที่เลือกไม่อยู่ในผังสาขานี้",
    not_on_chart: "กล่องนี้ไม่อยู่ในผัง",
    not_addable: "เพิ่มไม่ได้ — พนักงานไม่ได้สังกัดสาขานี้ หรือหัวหน้าที่เลือกไม่ถูกต้อง",
    forbidden_branch: "ไม่มีสิทธิ์แก้สาขานี้",
    invalid_body: "ข้อมูลไม่ถูกต้อง"
  };

  async function post(body: Record<string, unknown>): Promise<boolean> {
    setBusy(true); setErr(null);
    try {
      const res = await fetch(apiUrl("/api/admin/persona/orgchart"), {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) { setErr(errMap[j.error] ?? "บันทึกไม่สำเร็จ"); setNonce((n) => n + 1); return false; }
      startTransition(() => router.refresh());
      return true;
    } catch { setErr("เชื่อมต่อไม่สำเร็จ"); return false; }
    finally { setBusy(false); }
  }

  const bossNodeIds = (branch: OrgBranchData) => {
    const ok = new Set([...branch.auto.tier1, ...branch.auto.tier2]);
    return new Set(branch.placements.filter((p) => ok.has(p.userId)).map((p) => p.nodeId));
  };
  async function place(branch: OrgBranchData, p: { kind: "node" | "user"; id: number }, target: number | null) {
    if (target != null && !bossNodeIds(branch).has(target)) { setErr("ตั้งเป็นหัวหน้าได้เฉพาะผู้บริหารหรือหัวหน้างาน — กำหนดชั้นได้ที่ สายบังคับบัญชา"); return; }
    const done = p.kind === "node"
      ? await post({ action: "set-parent", branchId: branch.id, nodeId: p.id, parentNodeId: target })
      : await post({ action: "add", branchId: branch.id, userId: p.id, parentNodeId: target, fromProfile: false });
    if (done) setSel(null);
  }
  const drawFor = (branch: OrgBranchData): Draw => ({
    sel: sel && sel.branchId === branch.id ? sel : null,
    targets: bossNodeIds(branch),
    onNode: (nodeId) => {
      if (sel && sel.branchId === branch.id) {
        if (sel.kind === "node" && sel.id === nodeId) setSel(null);
        else void place(branch, sel, nodeId);
      } else { setErr(null); setSel({ kind: "node", id: nodeId, branchId: branch.id }); }
    },
    onDrop: (payload, target) => { const p = parsePayload(payload); if (p) void place(branch, p, target); }
  });

  const editBranch = editing ? branches.find((b) => b.id === editing.branchId) ?? null : null;
  const editNode = editBranch?.placements.find((p) => p.nodeId === editing?.nodeId) ?? null;
  const nodeName = (branch: OrgBranchData, nodeId: number) => {
    const p = branch.placements.find((x) => x.nodeId === nodeId);
    return p ? personName(p) : "—";
  };

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-slate-800">ผังองค์กร</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            {companyName ? <b>{companyName}</b> : null}
            {mode === "auto"
              ? " · สร้างอัตโนมัติจาก สายบังคับบัญชา (ผู้บริหาร → หัวหน้างาน) + ผู้บังคับบัญชา/ฝ่าย ในโปรไฟล์พนักงาน — แก้ที่ต้นทาง"
              : " · ผังวาดเอง — เพิ่มกล่อง/ลากเส้นในหน้านี้ (ไม่เกี่ยวกับการอนุมัติ)"}
          </p>
        </div>
        <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-sm">
          {(["auto", "manual"] as const).map((m) => (
            <button key={m} type="button" onClick={() => setMode(m)}
              className={`px-3 py-1 rounded-md transition ${mode === m ? "bg-white shadow-sm font-semibold text-slate-800" : "text-slate-500 hover:text-slate-700"}`}>
              {m === "auto" ? "อัตโนมัติ" : "วาดเอง"}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {multiBranch && (
          <button type="button" onClick={() => setTab("company")}
            className={`px-3 py-1.5 rounded-lg text-sm font-medium ${tab === "company" ? "bg-brand text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}>
            ภาพรวมบริษัท
          </button>
        )}
        {branches.map((b) => (
          <button key={b.id} type="button" onClick={() => setTab(String(b.id))}
            className={`px-3 py-1.5 rounded-lg text-sm font-medium ${tab === String(b.id) ? "bg-brand text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}>
            {b.name}
          </button>
        ))}
      </div>

      {mode === "auto" && (
        <div className="space-y-4">
          {(tab === "company" ? branches : branches.filter((b) => String(b.id) === tab)).map((b) => <AutoBranchCard key={b.id} branch={b} />)}
          <p className="text-xs text-slate-400">
            เส้นสาย = ผู้บังคับบัญชาที่ตั้งไว้ · ชั้นบนสุด = ผู้บริหาร (ชั้นที่ 2) · ถัดมา = หัวหน้างาน (ชั้นที่ 1) · ป้ายสี = ฝ่าย ·
            แก้ชั้นที่ <Link href="/admin/persona/approval-chain" className="text-brand underline">สายบังคับบัญชา</Link> · แก้ผู้บังคับบัญชา/ฝ่ายที่หน้าพนักงานแต่ละคน
          </p>
        </div>
      )}

      {mode === "manual" && err && <p className="text-sm text-rose-600">{err}</p>}
      {mode === "manual" && info && <p className="text-sm text-emerald-700">{info}</p>}

      {mode === "manual" && (tab === "company" ? (
        <div className="space-y-4">
          {branches.map((b) => (
            <div key={b.id} className="card">
              <h2 className="font-bold text-slate-800 mb-2">{b.name}</h2>
              {b.placements.length === 0
                ? <p className="text-sm text-slate-400">— ยังไม่มีผังของสาขานี้ —</p>
                : <BranchTree branch={b} editable={false} onEdit={() => {}} />}
            </div>
          ))}
        </div>
      ) : (
        branches.filter((b) => String(b.id) === tab).map((b) => {
          return (
            <div key={b.id} className="card space-y-3">
              {/* Add placement — pick person + who they're under */}
              {addFor === b.id ? (
                <div className="flex flex-wrap items-end gap-2">
                  <label className="block">
                    <span className="text-[11px] text-slate-500">พนักงาน</span>
                    <select className="input !w-auto" value={addUser} onChange={(e) => setAddUser(e.target.value)}>
                      <option value="">— เลือกพนักงาน —</option>
                      {b.candidates.map((c) => (
                        <option key={c.userId} value={c.userId}>{personName(c)}{c.jobTitle ? ` · ${c.jobTitle}` : ""}</option>
                      ))}
                    </select>
                  </label>
                  <label className="block">
                    <span className="text-[11px] text-slate-500">อยู่ใต้ (หัวหน้า)</span>
                    <select className="input !w-auto" value={addParent} onChange={(e) => setAddParent(e.target.value)}>
                      <option value="">ตามผู้บังคับบัญชาในโปรไฟล์ (อัตโนมัติ)</option>
                      <option value="top">บนสุด (ไม่มีหัวหน้า)</option>
                      {managerOptions(b).map((o) => <option key={o.nodeId} value={o.nodeId}>{o.label}</option>)}
                    </select>
                  </label>
                  <button type="button" disabled={busy || !addUser}
                    onClick={async () => {
                      if (await post({ action: "add", branchId: b.id, userId: Number(addUser), parentNodeId: addParent && addParent !== "top" ? Number(addParent) : null, fromProfile: addParent === "" })) {
                        setAddUser(""); setAddParent(""); setAddFor(null);
                      }
                    }}
                    className="btn-primary disabled:opacity-50">เพิ่ม</button>
                  <button type="button" onClick={() => { setAddFor(null); setAddUser(""); setAddParent(""); }} className="btn-secondary">ยกเลิก</button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" onClick={() => { setAddFor(b.id); setErr(null); }} disabled={busy || b.candidates.length === 0}
                    className="btn-secondary disabled:opacity-50">เพิ่มจากรายการ</button>
                  <button type="button" disabled={busy}
                    onClick={async () => {
                      setBusy(true); setErr(null); setInfo(null);
                      try {
                        const res = await fetch(apiUrl("/api/admin/persona/orgchart"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "link-profile", branchId: b.id }) });
                        const j = await res.json().catch(() => ({}));
                        if (!res.ok || !j.ok) setErr("เชื่อมสายไม่สำเร็จ");
                        else { setInfo(j.added > 0 ? `เชื่อมสายตามโปรไฟล์เพิ่ม ${j.added} เส้น` : "สายในผังตรงกับโปรไฟล์ครบแล้ว ไม่มีเส้นที่ต้องเพิ่ม"); startTransition(() => router.refresh()); }
                      } catch { setErr("เชื่อมต่อไม่สำเร็จ"); } finally { setBusy(false); }
                    }}
                    className="btn-secondary disabled:opacity-50">เชื่อมสายตามโปรไฟล์อัตโนมัติ</button>
                </div>
              )}

              <PlaceBar branch={b} sel={sel && sel.branchId === b.id ? sel : null} busy={busy}
                onPickUser={(userId) => { setErr(null); setSel(sel?.kind === "user" && sel.id === userId && sel.branchId === b.id ? null : { kind: "user", id: userId, branchId: b.id }); }}
                onTop={() => sel && place(b, sel, null)} onDropTop={(payload) => { const p = parsePayload(payload); if (p) void place(b, p, null); }}
                onEdit={() => sel?.kind === "node" && setEditing({ branchId: b.id, nodeId: sel.id })}
                onRemove={async () => { if (sel?.kind === "node" && window.confirm("เอากล่องนี้ออกจากผัง?") && await post({ action: "remove", branchId: b.id, nodeId: sel.id })) setSel(null); }}
                onCancel={() => setSel(null)} />
              {b.placements.length > 0 && (
                <DrawCtx.Provider value={drawFor(b)}>
                  <BranchTree branch={b} editable onEdit={(nodeId) => { setEditing({ branchId: b.id, nodeId }); setErr(null); }} />
                </DrawCtx.Provider>
              )}
            </div>
          );
        })
      ))}

      {mode === "manual" && (
        <p className="text-xs text-slate-400">
          เส้นสาย = ใครดูแลใคร (หัวหน้าอยู่บน) · ป้ายสี = แผนก · คนเดียวเพิ่มได้หลายกล่อง และอยู่ใต้ได้หลายหัวหน้า
        </p>
      )}

      {/* Edit dialog */}
      {editing && editNode && editBranch && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-start justify-center overflow-y-auto p-4"
          onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) setEditing(null); }}>
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md my-8 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-slate-800">{personName(editNode)}</h3>
              <button type="button" onClick={() => setEditing(null)} disabled={busy}
                className="text-slate-400 hover:text-slate-600 text-xl leading-none">×</button>
            </div>
            {editNode.jobTitle && <p className="text-xs text-slate-500 -mt-2">{editNode.jobTitle}</p>}

            <label className="block">
              <span className="text-xs text-slate-500">แผนก</span>
              <input key={`dept-${editNode.nodeId}-${nonce}`} className="input" list={`dept-${editBranch.id}`}
                defaultValue={editNode.department ?? ""} maxLength={60} placeholder="เช่น FOH, BOH, ครัว, บริการ"
                onBlur={(e) => {
                  const v = e.target.value.trim();
                  if (v !== (editNode.department ?? "")) post({ action: "department", branchId: editBranch.id, nodeId: editNode.nodeId, department: v || null });
                }} />
              <datalist id={`dept-${editBranch.id}`}>
                {editBranch.departments.map((d) => <option key={d} value={d} />)}
              </datalist>
            </label>

            {/* Managers (parents) — supports more than one */}
            <div>
              <span className="text-xs text-slate-500">หัวหน้า (อยู่ใต้) — เพิ่มได้มากกว่าหนึ่งคน</span>
              <div className="mt-1 space-y-1">
                {editNode.parentNodeIds.filter((pid) => editBranch.placements.some((p) => p.nodeId === pid)).length === 0 && (
                  <div className="text-[12px] text-slate-400">— อยู่บนสุด (ยังไม่มีหัวหน้า) —</div>
                )}
                {editNode.parentNodeIds.filter((pid) => editBranch.placements.some((p) => p.nodeId === pid)).map((pid) => (
                  <div key={pid} className="flex items-center justify-between rounded-lg bg-slate-50 border border-slate-200 px-2.5 py-1">
                    <span className="text-sm text-slate-700">{nodeName(editBranch, pid)}</span>
                    <button type="button" disabled={busy}
                      onClick={() => post({ action: "remove-parent", branchId: editBranch.id, nodeId: editNode.nodeId, parentNodeId: pid })}
                      className="text-xs text-rose-500 hover:text-rose-700 disabled:opacity-50">เอาออก</button>
                  </div>
                ))}
              </div>
              <select key={`addmgr-${editNode.nodeId}-${nonce}`} className="input mt-2" defaultValue="" disabled={busy}
                onChange={(e) => { const v = e.target.value; if (v) post({ action: "add-parent", branchId: editBranch.id, nodeId: editNode.nodeId, parentNodeId: Number(v) }); }}>
                <option value="">+ เพิ่มหัวหน้า…</option>
                {(() => {
                  const exclude = descendantsOf(editBranch.placements, editNode.nodeId);
                  const current = new Set(editNode.parentNodeIds);
                  const blocked = new Set<number>([editNode.nodeId, ...exclude, ...current]);
                  return managerOptions(editBranch, blocked).map((o) => <option key={o.nodeId} value={o.nodeId}>{o.label}</option>);
                })()}
              </select>
            </div>

            <div className="flex justify-between items-center pt-1">
              <button type="button" disabled={busy}
                onClick={async () => { if (await post({ action: "remove", branchId: editBranch.id, nodeId: editNode.nodeId })) setEditing(null); }}
                className="text-sm text-rose-600 hover:underline disabled:opacity-50">ลบกล่องนี้ออกจากผัง</button>
              <button type="button" onClick={() => setEditing(null)} disabled={busy}
                className="btn-secondary disabled:opacity-50">เสร็จ</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** One branch's derived chart: headcount by ฝ่าย, the tree, and what's still unset. */
function AutoBranchCard({ branch }: { branch: OrgBranchData }) {
  const a = branch.auto;
  const chainEmpty = a.tier1.length === 0 && a.tier2.length === 0;
  return (
    <div className="card space-y-3">
      <div className="flex items-baseline justify-between gap-3 flex-wrap">
        <h2 className="font-bold text-slate-800">{branch.name}</h2>
        <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
          {a.counts.map((c) => (
            <span key={c.department ?? "none"} className={`px-2 py-0.5 rounded-full border ${c.department ? departmentTone(c.department) : "bg-slate-50 text-slate-400 border-slate-200"}`}>
              {c.label} {c.count} คน
            </span>
          ))}
        </div>
      </div>
      {chainEmpty ? (
        <p className="text-sm text-slate-400 py-6 text-center">
          ยังไม่ได้ตั้งสายบังคับบัญชาของสาขานี้ — <Link href="/admin/persona/approval-chain" className="text-brand underline">ตั้งผู้บริหารและหัวหน้างาน</Link> แล้วผังจะขึ้นเอง
        </p>
      ) : a.placements.length === 0 ? (
        <p className="text-sm text-slate-400 py-6 text-center">ยังไม่มีพนักงานในสาขานี้</p>
      ) : (
        <BranchTree branch={branch} placements={a.placements} editable={false} onEdit={() => {}} />
      )}
      {a.issues.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-3">
          <div className="text-xs font-bold text-amber-800 mb-1">ยังไม่ครบ {a.issues.length} รายการ — ผังจะสมบูรณ์เมื่อแก้ที่หน้าพนักงาน</div>
          <ul className="text-xs text-amber-900 space-y-0.5">
            {a.issues.map((i, idx) => (
              <li key={`${i.userId}-${i.kind}-${idx}`}>
                • {i.text} — <Link href={`/admin/persona/employees/${i.userId}`} className="underline">แก้ไข</Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function BranchTree({ branch, placements, editable, onEdit }: {
  branch: OrgBranchData; placements?: OrgPlacementLite[]; editable: boolean; onEdit: (nodeId: number) => void;
}) {
  const source = placements ?? branch.placements;
  const roots = useMemo(() => buildOrgForest(source), [source]);
  if (roots.length === 0) return null;
  return (
    <div className="overflow-x-auto">
      <div className="orgtree inline-block min-w-full text-center">
        <ul>
          {roots.map((n) => <OrgNode key={n.key} node={n} editable={editable} onEdit={onEdit} />)}
        </ul>
      </div>
      <style jsx global>{`
        .orgtree ul { display: flex; justify-content: center; padding-top: 18px; position: relative; margin: 0; list-style: none; padding-left: 0; }
        .orgtree > ul { padding-top: 0; }
        .orgtree li { list-style: none; position: relative; padding: 18px 10px 0; }
        .orgtree li::before, .orgtree li::after {
          content: ''; position: absolute; top: 0; right: 50%;
          border-top: 2px solid #cbd5e1; width: 50%; height: 18px;
        }
        .orgtree li::after { right: auto; left: 50%; border-left: 2px solid #cbd5e1; }
        .orgtree li::before { border-right: 2px solid #cbd5e1; }
        .orgtree li:only-child::after, .orgtree li:only-child::before { display: none; }
        .orgtree li:only-child { padding-top: 0; }
        .orgtree li:first-child::before, .orgtree li:last-child::after { border: 0 none; }
        .orgtree li:last-child::before { border-right: 2px solid #cbd5e1; border-radius: 0 6px 0 0; }
        .orgtree li:first-child::after { border-radius: 6px 0 0 0; }
        .orgtree ul ul::before {
          content: ''; position: absolute; top: 0; left: 50%;
          border-left: 2px solid #cbd5e1; width: 0; height: 18px;
        }
      `}</style>
    </div>
  );
}

function OrgNode({ node, editable, onEdit }: { node: OrgTreeNode; editable: boolean; onEdit: (nodeId: number) => void }) {
  const dual = node.mgrCount > 1;
  const draw = useContext(DrawCtx);
  const [over, setOver] = useState(false);
  const picked = draw?.sel?.kind === "node" && draw.sel.id === node.nodeId;
  const isTarget = !!draw?.sel && draw.targets.has(node.nodeId) && !picked;
  const canDrop = !!draw && draw.targets.has(node.nodeId);
  const click = editable ? () => (draw ? draw.onNode(node.nodeId) : onEdit(node.nodeId)) : undefined;
  return (
    <li>
      <div className={`inline-flex items-center gap-2.5 align-top rounded-2xl border px-3 py-2 bg-white shadow-sm text-left transition ${picked ? "border-teal-500 ring-2 ring-teal-400 bg-teal-50" : over ? "border-teal-500 bg-teal-50 ring-2 ring-teal-300" : isTarget ? "border-dashed border-teal-400" : "border-slate-200"} ${editable ? "cursor-pointer hover:border-brand" : ""}`}
        onClick={click}
        draggable={editable && !!draw}
        onDragStart={editable && draw ? (e) => { e.dataTransfer.setData("text/plain", `node:${node.nodeId}`); e.dataTransfer.effectAllowed = "move"; } : undefined}
        onDragOver={canDrop ? (e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (!over) setOver(true); } : undefined}
        onDragLeave={canDrop ? () => setOver(false) : undefined}
        onDrop={canDrop ? (e) => { e.preventDefault(); setOver(false); draw!.onDrop(e.dataTransfer.getData("text/plain"), node.nodeId); } : undefined}
        role={editable ? "button" : undefined}>
        <StaffAvatar userId={node.userId} photo={node.photo} name={node.displayName} size={44} />
        <div className="min-w-0">
        {editable ? (
          <div className="font-semibold text-slate-800 text-sm whitespace-nowrap">{personName(node)}</div>
        ) : (
          // Derived chart (owner 2026-10-04): click the name → that person's profile settings,
          // where supervisor(s) and ฝ่าย are set.
          <Link href={`/admin/persona/employees/${node.userId}`} title="เปิดโปรไฟล์ / ตั้งค่าพนักงาน"
            className="font-semibold text-slate-800 text-sm whitespace-nowrap hover:text-brand hover:underline">{personName(node)}</Link>
        )}
        {node.jobTitle && <div className="text-[11px] text-slate-500 whitespace-nowrap">{node.jobTitle}</div>}
        <div className="flex items-center gap-1 mt-1">
          {node.department && (
            <span className={`inline-block text-[10px] font-bold px-1.5 py-0.5 rounded-full border ${deptColor(node.department)}`}>
              {node.department}
            </span>
          )}
          {dual && (
            <span className="inline-block text-[10px] font-bold px-1.5 py-0.5 rounded-full border bg-slate-100 text-slate-500 border-slate-200"
              title="ขึ้นตรงกับหัวหน้าหลายคน">ขึ้นตรง {node.parentNodeIds.length}</span>
          )}
        </div>
        </div>
      </div>
      {node.children.length > 0 && (
        <ul>
          {node.children.map((c) => <OrgNode key={c.key} node={c} editable={editable} onEdit={onEdit} />)}
        </ul>
      )}
    </li>
  );
}


/** The strip above a hand-drawn chart: people not on the chart yet (drag or tap), the "top of the chart" drop zone, and what to do with the picked box. */
function PlaceBar({ branch, sel, busy, onPickUser, onTop, onDropTop, onEdit, onRemove, onCancel }: {
  branch: OrgBranchData; sel: Picked | null; busy: boolean; onPickUser: (userId: number) => void; onTop: () => void;
  onDropTop: (payload: string) => void; onEdit: () => void; onRemove: () => void; onCancel: () => void;
}) {
  const [overTop, setOverTop] = useState(false);
  const placed = new Set(branch.placements.map((p) => p.userId));
  const waiting = branch.candidates.filter((c) => !placed.has(c.userId));
  const pickedNode = sel?.kind === "node" ? branch.placements.find((p) => p.nodeId === sel.id) ?? null : null;
  const pickedUser = sel?.kind === "user" ? branch.candidates.find((c) => c.userId === sel.id) ?? null : null;
  const who = pickedNode ?? pickedUser;
  return (
    <div className="space-y-2">
      {waiting.length > 0 && (
        <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3">
          <div className="mb-2 text-xs font-semibold text-slate-600">ยังไม่อยู่ในผัง {waiting.length} คน — ลากไปวางใต้หัวหน้า หรือแตะชื่อแล้วแตะหัวหน้า</div>
          <div className="flex flex-wrap gap-2">
            {waiting.map((c) => {
              const on = sel?.kind === "user" && sel.id === c.userId;
              return (
                <button key={c.userId} type="button" draggable onClick={() => onPickUser(c.userId)}
                  onDragStart={(e) => { e.dataTransfer.setData("text/plain", `user:${c.userId}`); e.dataTransfer.effectAllowed = "move"; }}
                  className={`inline-flex min-h-[44px] items-center gap-2 rounded-full border bg-white py-1 pl-1 pr-3 text-sm shadow-sm transition ${on ? "border-teal-500 ring-2 ring-teal-400 bg-teal-50" : "border-slate-200 hover:border-brand"}`}>
                  <StaffAvatar userId={c.userId} photo={c.photo} name={c.displayName} size={32} />
                  <span className="whitespace-nowrap text-slate-800">{personName(c)}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
      <div onDragOver={(e) => { e.preventDefault(); if (!overTop) setOverTop(true); }} onDragLeave={() => setOverTop(false)}
        onDrop={(e) => { e.preventDefault(); setOverTop(false); onDropTop(e.dataTransfer.getData("text/plain")); }}
        className={`rounded-2xl border border-dashed px-3 py-2 text-center text-xs transition ${overTop ? "border-teal-500 bg-teal-50 text-teal-800" : "border-slate-300 text-slate-500"}`}>
        {sel ? "วางที่นี่ = บนสุดของผัง (ไม่มีหัวหน้า)" : "ลากกล่องหรือชื่อมาวางที่นี่ = บนสุดของผัง · หรือแตะกล่องเพื่อเลือก แล้วแตะกล่องหัวหน้า"}
      </div>
      {who && (
        <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-teal-300 bg-teal-50 px-3 py-2">
          <StaffAvatar userId={who.userId} photo={"photo" in who ? who.photo : null} name={who.displayName} size={32} />
          <div className="min-w-0 flex-1 text-sm"><b className="text-slate-800">{personName(who)}</b><span className="text-slate-600"> — แตะกล่องหัวหน้าที่ต้องการให้ขึ้นตรง (กรอบเส้นประสีเขียว)</span></div>
          <div className="flex flex-wrap gap-1.5">
            <button type="button" className="btn-sm" disabled={busy} onClick={onTop}>วางบนสุด</button>
            {pickedNode && <button type="button" className="btn-sm" disabled={busy} onClick={onEdit}>แก้รายละเอียด</button>}
            {pickedNode && <button type="button" className="btn-sm is-ghost !text-rose-600" disabled={busy} onClick={onRemove}>เอาออกจากผัง</button>}
            <button type="button" className="btn-sm is-ghost" onClick={onCancel}>ยกเลิก</button>
          </div>
        </div>
      )}
    </div>
  );
}
