"use client";

import { useCallback, useEffect, useState } from "react";
import { apiUrl } from "@/lib/url";
import PinPromptModal from "@/app/components/PinPromptModal";
import { BRANCH_POSITIONS, POSITION_TH, parseRule, type Position } from "@/lib/approval-rule";
import DoaSheetView from "@/app/components/DoaSheetView";
import type { DoaSheet } from "@/lib/doa-sheet";
import { DOA_POSITIONS, breakpoints, compileRule, policyProblem, sanitizePolicy, type Band, type DoaPolicy } from "@/lib/doa-policy";

type Rule = string;
type TierRow = { upTo: string; rule: Rule };
type Tier = { id: number | null; accountId: number | null; upTo: number | null; rule: Rule };
type Person = { id: number; name: string; role: string; cLevel: boolean; top: boolean };
type Account = { id: number; name: string; last4: string | null; purpose: string | null; ownTiers: Tier[]; approverIds: number[]; effective: Tier[] };
type Holders = Record<"am" | "bh" | "dh" | "sup", number[]>;
type DeptRow = { name: string; dh: number[]; sup: number[]; suggested: number | null };
type BranchRow = { id: number; name: string; tiers: Tier[]; positions: Holders; explicit: Holders; departments: DeptRow[]; execs: number[] };
type Snap = { notifyLevels: Position[]; sheet: DoaSheet; shareToken: string | null; policy: DoaPolicy | null; defaultPolicy: DoaPolicy; limits: Record<"sup" | "dh" | "bh" | "am", number | null>; overQuotaRule: Rule; fundRule: Rule; quotesRequired: boolean; accounts: Account[]; globalTiers: Tier[]; defaultTiers: Tier[]; people: Person[]; executiveIds: number[]; branches: BranchRow[]; staff: Array<{ id: number; name: string }> };
const PURPOSE_TH: Record<string, string> = { savings: "บัญชีออม", working: "เงินหมุนเวียน", payroll_tax: "Payroll + ภาษี", procurement: "จัดซื้อ", other: "อื่นๆ" };
const baht = (n: number) => n.toLocaleString("th-TH");

async function call(method: string, body?: unknown): Promise<{ ok: boolean; j: Record<string, unknown> }> {
  try { const r = await fetch(apiUrl("/api/admin/accounta/authority"), { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined }); const j = await r.json().catch(() => ({})); return { ok: r.ok && j.ok !== false, j }; }
  catch { return { ok: false, j: { message: "เชื่อมต่อไม่สำเร็จ" } }; }
}

export default function AuthorityClient() {
  const [snap, setSnap] = useState<Snap | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pin, setPin] = useState("");   // the owner's PIN, kept only in this page while it is unlocked
  const [ask, setAsk] = useState<{ run: () => void } | null>(null);
  const load = useCallback(async () => { const r = await call("GET"); if (r.ok) setSnap(r.j as unknown as Snap); else setMsg({ ok: false, text: (r.j.message as string) ?? "โหลดไม่สำเร็จ" }); }, []);
  useEffect(() => { load(); }, [load]);
  async function act(body: Record<string, unknown>, okText: string) { setMsg(null); const r = await call("POST", { ...body, pin: (body.pin as string | undefined) ?? pin }); setMsg({ ok: r.ok, text: r.ok ? okText : (r.j.message as string) ?? "ไม่สำเร็จ" }); if (r.ok) await load(); return r.ok; }
  if (!snap) return <div className="card text-sm text-slate-500">กำลังโหลด…</div>;
  const execs = snap.people.filter((p) => p.cLevel || p.role === "super_admin" || p.top);
  const nm = (id: number) => snap.staff.find((x) => x.id === id)?.name ?? `#${id}`;

  return (
    <div className="space-y-4">
      {msg && <div role="status" className={`rounded-lg px-4 py-2 text-sm border ${msg.ok ? "bg-emerald-50 text-emerald-800 border-emerald-200" : "bg-rose-50 text-rose-800 border-rose-200"}`}>{msg.text}</div>}

      {ask && <PinPromptModal title="ใส่ PIN เพื่อแก้ไข" description="ส่วนนี้กระทบการอนุมัติใบขอซื้อทุกใบ จึงต้องยืนยันตัวตนด้วย PIN 4 หลักก่อนแก้ ปลดล็อกแล้วแก้ได้ทุกส่วนในหน้านี้จนกว่าจะล็อกอีกครั้งหรือออกจากหน้า" submitLabel="ยืนยัน" onClose={() => setAsk(null)} onSubmit={async (v) => { const r = await call("POST", { action: "verify_pin", pin: v }); if (!r.ok) return { ok: false as const, message: (r.j.message as string) ?? "PIN ไม่ถูกต้อง" }; setPin(v); const run = ask.run; setAsk(null); run(); return { ok: true as const }; }} />}
      {pin && <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800"><span>ปลดล็อกแล้ว แก้ไขได้ทุกส่วนในหน้านี้</span><button type="button" className="btn-secondary min-h-[36px] px-3 text-xs" onClick={() => setPin("")}>ล็อกอีกครั้ง</button></div>}

      <section className="card space-y-4" aria-label="ภาพรวมอำนาจอนุมัติ">
        <DoaSheetView sheet={snap.sheet} />
        <ShareLink token={snap.shareToken} pinned={!!pin} requestUnlock={(run) => setAsk({ run })} onCreate={() => act({ action: "doa_share", mode: "create" }, "สร้างลิงก์แล้ว")} onRevoke={() => act({ action: "doa_share", mode: "revoke" }, "ปิดลิงก์แล้ว")} />
      </section>

      <NotifyLevels levels={snap.notifyLevels} onSave={(levels) => act({ action: "set_notify_levels", levels }, "บันทึกระดับที่รับแจ้งเตือนแล้ว")} />

      <PolicySection saved={snap.policy} initial={snap.policy ?? snap.defaultPolicy} pinned={!!pin} requestUnlock={(run) => setAsk({ run })} onSave={(p) => act({ action: "set_doa_policy", policy: p }, "บันทึกเกณฑ์อำนาจอนุมัติแล้ว มีผลกับใบขอซื้อทุกใบทันที")} />

      {pin ? (
      <section className="card space-y-2" aria-label="ผู้บริหารสูงสุด">
        <h2 className="font-bold text-slate-800">ผู้ดำรงตำแหน่งผู้บริหารสูงสุด (CEO)</h2>
        <p className="text-xs text-slate-500">ผู้ที่ติ๊กไว้ คือผู้ที่ระบบนับเป็นผู้บริหารสูงสุด (ถ้ายังไม่ติ๊กใคร เจ้าของระบบทำหน้าที่แทน)</p>
        <ul className="grid gap-2 sm:grid-cols-2">
          {execs.map((p) => (
            <li key={p.id}><label className={`flex items-center gap-3 rounded-xl border px-3 py-2 min-h-[48px] cursor-pointer ${p.top ? "border-brand bg-brand/5" : "border-slate-200"}`}>
              <input type="checkbox" className="h-5 w-5" checked={p.top} onChange={(e) => act({ action: "set_top", userId: p.id, value: e.target.checked }, e.target.checked ? `ตั้ง ${p.name} เป็นผู้บริหารสูงสุดแล้ว` : `เอา ${p.name} ออกจากผู้บริหารสูงสุดแล้ว`)} />
              <span className="min-w-0"><span className="block text-sm font-medium break-words">{p.name}</span><span className="block text-[11px] text-slate-500">{p.role === "super_admin" ? "เจ้าของระบบ" : p.cLevel ? "ผู้บริหาร" : "แอดมิน"}</span></span>
            </label></li>
          ))}
        </ul>
        {execs.length === 0 && <p className="text-sm text-slate-500">ยังไม่มีผู้บริหาร — ตั้งป้ายผู้บริหารที่หน้าพนักงานก่อน</p>}
      </section>
      ) : (
        <LockedCard title="ผู้ดำรงตำแหน่งผู้บริหารสูงสุด (CEO)" lines={[]} onUnlock={() => setAsk({ run: () => undefined })} />
      )}

      {pin ? (
      <PositionsSection branches={snap.branches} staff={snap.staff} onSave={(branchId, position, ids, label) => act({ action: "set_positions", branchId, position, userIds: ids }, `บันทึก${label}แล้ว`)} onSaveExecs={(branchId, ids, label) => act({ action: "set_branch_execs", branchId, userIds: ids }, `บันทึก${label}แล้ว`)} execPeople={execs} onSaveDept={(branchId, department, position, ids, label) => act({ action: "set_dept_positions", branchId, department, position, userIds: ids }, `บันทึก${label}แล้ว`)} />
      ) : (
        <LockedCard title="ตำแหน่งผู้อนุมัติรายสาขา" lines={[]} onUnlock={() => setAsk({ run: () => undefined })} />
      )}
    </div>
  );
}

/** A saved section shown as plain text; editing it asks for the PIN first. */
function LockedCard({ title, lines, onUnlock }: { title: string; lines: string[]; onUnlock: () => void }) {
  return (
    <section className="card space-y-2" aria-label={title}>
      <h2 className="font-bold text-slate-800">{title}</h2>
      {lines.length > 0 && <ul className="space-y-1 text-sm text-slate-700">{lines.map((l) => <li key={l} className="break-words">{l}</li>)}</ul>}
      <button type="button" className="btn-secondary min-h-[44px] px-6" onClick={onUnlock}>แก้ไข (ต้องใส่ PIN)</button>
    </section>
  );
}

const STEP = "flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand text-sm font-bold text-white";

/** The three steps of the delegation of authority (owner 2026-12-24): positions → what each may approve (alone or with whom) → who joins when the PR is over its quota. */
function PolicySection({ saved, initial, onSave, pinned, requestUnlock }: { saved: DoaPolicy | null; initial: DoaPolicy; onSave: (p: DoaPolicy) => Promise<boolean>; pinned: boolean; requestUnlock: (run: () => void) => void }) {
  const [pol, setPol] = useState<DoaPolicy>(initial);
  const [open, setOpen] = useState(false);
  const locked = !!saved && !open;
  useEffect(() => setPol(initial), [JSON.stringify(initial)]);   // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = !saved || JSON.stringify(pol) !== JSON.stringify(initial);
  const problem = policyProblem(sanitizePolicy(pol));
  const active = DOA_POSITIONS.filter((p) => pol.on[p]);
  const setBands = (p: Position, f: (b: Band[]) => Band[]) => setPol({ ...pol, bands: { ...pol.bands, [p]: f(pol.bands[p] ?? []) } });
  const setOver = (key: "overMain" | "overCeiling", p: Position, v: Position[]) => setPol({ ...pol, [key]: { ...pol[key], [p]: v } });
  const toggle = (p: Position, v: boolean) => setPol({ ...pol, on: { ...pol.on, [p]: v }, bands: { ...pol.bands, [p]: (pol.bands[p] ?? []).length ? pol.bands[p] : [{ upTo: null, with: [] }] } });
  const clean = sanitizePolicy(pol);
  const bps = problem ? [] : breakpoints(clean);
  const rows = [...bps.map((b, i) => ({ label: i === 0 ? `ไม่เกิน ${baht(b)} บาท` : `เกิน ${baht(bps[i - 1])} ถึง ${baht(b)} บาท`, total: b })), { label: bps.length ? `เกิน ${baht(bps[bps.length - 1])} บาท` : "ทุกยอด", total: (bps[bps.length - 1] ?? 0) + 1 }];

  return (
    <section className="card space-y-5" aria-label="เกณฑ์อำนาจอนุมัติ">
      <div>
        <h2 className="font-bold text-slate-800">เกณฑ์อำนาจอนุมัติใบขอซื้อ</h2>
        <p className="text-xs text-slate-500">ตั้งเกณฑ์เดียวใช้ทุกสาขา ตั้งตามลำดับสามขั้นตอนด้านล่าง เมื่อบันทึกแล้วจะใช้แทนเกณฑ์เดิมทั้งหมด (ขั้นตามบัญชี ขั้นตามสาขา วงเงินรายตำแหน่ง และเกณฑ์ในวงเงินที่เบิกไว้)</p>
        {!saved && <p className="mt-1 rounded-lg bg-amber-50 px-3 py-1.5 text-xs text-amber-800">ยังไม่ได้บันทึก ระบบยังใช้เกณฑ์เดิมอยู่ ค่าที่เห็นเป็นค่าตั้งต้นตามที่คุณกำหนดไว้ ปรับแล้วกดบันทึก</p>}
      </div>

      {!locked && (<>
      <div className="space-y-2">
        <h3 className="flex items-center gap-2 font-semibold text-slate-800"><span className={STEP}>1</span>เลือกตำแหน่งที่ใช้อนุมัติ</h3>
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {DOA_POSITIONS.map((p) => (
            <li key={p}><label className={`flex min-h-[48px] cursor-pointer items-center gap-3 rounded-xl border px-3 py-2 ${pol.on[p] ? "border-brand bg-brand/5" : "border-slate-200"}`}>
              <input type="checkbox" className="h-5 w-5" checked={!!pol.on[p]} onChange={(e) => toggle(p, e.target.checked)} />
              <span className="text-sm font-medium">{POSITION_TH[p]}</span>
            </label></li>
          ))}
        </ul>
      </div>

      <div className="space-y-2">
        <h3 className="flex items-center gap-2 font-semibold text-slate-800"><span className={STEP}>2</span>แต่ละตำแหน่งอนุมัติได้ยอดเท่าไร คนเดียวหรือร่วมกับใคร</h3>
        <div className="grid gap-3 lg:grid-cols-2">
          {active.map((p) => (
            <div key={p} className="space-y-2 rounded-xl border border-slate-200 p-3">
              <div className="text-sm font-semibold text-slate-700">{POSITION_TH[p]}</div>
              {(pol.bands[p] ?? []).map((b, i) => (
                <div key={i} className="space-y-1.5 rounded-lg bg-slate-50 p-2.5">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="text-slate-600">อนุมัติได้ไม่เกิน</span>
                    <input className="input !w-32 min-h-[40px] text-right" inputMode="decimal" placeholder="ไม่จำกัด" value={b.upTo ?? ""} onChange={(e) => { const v = e.target.value.replace(/,/g, "").trim(); if (v === "") setBands(p, (x) => x.map((y, j) => (j === i ? { ...y, upTo: null } : y))); else if (Number.isFinite(Number(v)) && Number(v) >= 0) setBands(p, (x) => x.map((y, j) => (j === i ? { ...y, upTo: Number(v) } : y))); }} aria-label={`วงเงินของ${POSITION_TH[p]}`} />
                    <span className="text-slate-600">บาท</span>
                    {(pol.bands[p] ?? []).length > 1 && <button type="button" className="ml-auto text-xs text-rose-600" onClick={() => setBands(p, (x) => x.filter((_, j) => j !== i))}>ลบช่วงนี้</button>}
                  </div>
                  <Chips label="ร่วมกับ" empty="คนเดียว" value={b.with} options={active} onChange={(v) => setBands(p, (x) => x.map((y, j) => (j === i ? { ...y, with: v } : y)))} />
                </div>
              ))}
              <button type="button" className="btn-secondary min-h-[40px] px-3 text-xs" onClick={() => setBands(p, (x) => [...x, { upTo: null, with: [] }])}>เพิ่มช่วงวงเงิน</button>
              <label className="flex cursor-pointer items-start gap-2 text-xs text-slate-600"><input type="checkbox" className="mt-0.5 h-4 w-4" checked={pol.selfApprove?.[p] === true} onChange={(e) => setPol({ ...pol, selfApprove: { ...pol.selfApprove, [p]: e.target.checked } })} /><span>ถ้าผู้ขออยู่ตำแหน่งนี้ อนุมัติใบของตัวเองคนเดียวได้ (ถ้าไม่ติ๊ก ต้องมีผู้อนุมัติคนอื่นที่ไม่ใช่ผู้ขอร่วมด้วย)</span></label>
            </div>
          ))}
          {active.length === 0 && <p className="text-sm text-slate-500">เลือกตำแหน่งในขั้นที่ 1 ก่อน</p>}
        </div>
        <p className="text-xs text-slate-500">ช่องวงเงินเว้นว่าง = ไม่จำกัด ถ้าตำแหน่งหนึ่งมีหลายช่วงวงเงิน ระบบใช้ช่วงที่ยอดของใบขอซื้อเข้าเป็นช่วงแรก ใบขอซื้อหนึ่งใบมีผู้อนุมัติได้สูงสุด 4 คน</p>
      </div>

      <div className="space-y-2">
        <h3 className="flex items-center gap-2 font-semibold text-slate-800"><span className={STEP}>3</span>ถ้ายอดอยู่ในอำนาจของตำแหน่งนั้น แต่ใบเกินโควตา ต้องอนุมัติร่วมกับใคร</h3>
        <div className="grid gap-3 lg:grid-cols-2">
          {active.map((p) => (
            <div key={p} className="space-y-2 rounded-xl border border-slate-200 p-3">
              <div className="text-sm font-semibold text-slate-700">{POSITION_TH[p]}</div>
              <Chips label="เกินโควตาหลัก ต้องมีร่วมด้วย" empty="ไม่ต้องมีเพิ่ม" value={pol.overMain[p] ?? []} options={active} onChange={(v) => setOver("overMain", p, v)} />
              <Chips label="เกินโควตาสำรอง ต้องมีร่วมด้วย" empty="ไม่ต้องมีเพิ่ม" value={pol.overCeiling[p] ?? []} options={active} onChange={(v) => setOver("overCeiling", p, v)} />
            </div>
          ))}
        </div>
        <p className="text-xs text-slate-500">ผู้ร่วมอนุมัติในขั้นนี้เพิ่มจากขั้นที่ 2 ใบที่เกินโควตาต้องใส่เหตุผลเสมอ โควตาหลักและโควตาสำรองดูได้จากการ์ดงบในใบขอซื้อ</p>
      </div>

      </>)}

      {!locked && <div className="space-y-2">
        <h3 className="font-semibold text-slate-800">สรุปผลตามยอดเงิน (ตัวอย่างตามที่กำลังแก้)</h3>
        {problem ? <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{problem}</p> : (
          <div className="overflow-hidden rounded-xl border border-slate-200 text-sm">
            <div className="hidden grid-cols-[9rem_1fr_1fr_1fr] gap-3 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-500 lg:grid">
              <div>ช่วงยอดเงิน</div><div>ปกติ</div><div className="text-amber-700">เกินโควตาหลัก</div><div className="text-rose-700">เกินโควตาสำรอง</div>
            </div>
            <ul className="divide-y divide-slate-100">
              {rows.map((r) => (
                <li key={r.label} className="grid gap-x-3 gap-y-2 px-3 py-2.5 lg:grid-cols-[9rem_1fr_1fr_1fr]">
                  <div className="font-semibold text-slate-800">{r.label}</div>
                  <RuleCell tag="ปกติ" tagClass="text-slate-400" rule={compileRule(clean, r.total, "none")} />
                  <RuleCell tag="เกินโควตาหลัก" tagClass="text-amber-700" rule={compileRule(clean, r.total, "main")} />
                  <RuleCell tag="เกินโควตาสำรอง" tagClass="text-rose-700" rule={compileRule(clean, r.total, "ceiling")} />
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>}

      {locked ? (
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="btn-secondary min-h-[44px] px-6" onClick={() => (pinned ? setOpen(true) : requestUnlock(() => setOpen(true)))}>แก้ไขเกณฑ์ (ต้องใส่ PIN)</button>
          <span className="text-xs text-slate-500">บันทึกแล้ว ซ่อนไว้เพื่อป้องกันการแก้โดยไม่ตั้งใจ</span>
        </div>
      ) : (
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn-primary min-h-[44px] px-6" disabled={!!problem || !dirty} onClick={async () => { if (await onSave(clean)) setOpen(false); }}>บันทึกเกณฑ์อำนาจอนุมัติ</button>
        {dirty && saved && <button type="button" className="btn-secondary min-h-[44px] px-4 text-sm" onClick={() => setPol(initial)}>ยกเลิกที่แก้</button>}
        {saved && <button type="button" className="btn-secondary min-h-[44px] px-4 text-sm" onClick={() => { setPol(initial); setOpen(false); }}>ปิดการแก้ไข</button>}
      </div>
      )}
    </section>
  );
}

const SHORT: Record<Position, string> = POSITION_TH;
/** A rule in short: the people who may sign alone on one line, then each combination on its own line. */
function RuleCell({ tag, tagClass, rule }: { tag: string; tagClass: string; rule: string | null }) {
  const alts = rule ? parseRule(rule) ?? [] : [];
  const solo = alts.filter((a) => a.length === 1).map((a) => SHORT[a[0]]);
  const combos = alts.filter((a) => a.length > 1).map((a) => {
    const c = new Map<Position, number>();
    a.forEach((x) => c.set(x, (c.get(x) ?? 0) + 1));
    return [...c.entries()].map(([x, k]) => (k > 1 ? `${SHORT[x]} ${k} คน` : SHORT[x])).join(" + ");
  });
  return (
    <div className="space-y-0.5">
      <div className={`text-[11px] font-semibold lg:hidden ${tagClass}`}>{tag}</div>
      {solo.length > 0 && <div><div className="text-slate-400">คนเดียว:</div>{solo.map((x) => <div key={x}>{x}</div>)}</div>}
      {combos.map((c) => <div key={c}>{c}</div>)}
      {!alts.length && <div className="text-slate-400">—</div>}
    </div>
  );
}

/** "Alone" or "together with …" as dropdowns: the first picks alone / one position, and once one is chosen another dropdown lets a further position be added (up to three). */
function Chips({ label, empty, value, options, onChange }: { label: string; empty: string; value: Position[]; options: Position[]; onChange: (v: Position[]) => void }) {
  const slots = Math.min(value.length + 1, 3);
  return (
    <div className="space-y-1">
      <div className="text-xs text-slate-500">{label}</div>
      <div className="space-y-1.5">
        {Array.from({ length: slots }, (_, i) => (
          <select key={i} className="input min-h-[40px] w-full text-sm" value={value[i] ?? ""} aria-label={`${label} ลำดับที่ ${i + 1}`}
            onChange={(e) => { const v = e.target.value as Position | ""; onChange(v === "" ? value.slice(0, i) : [...value.slice(0, i), v, ...value.slice(i + 1)]); }}>
            <option value="">{i === 0 ? empty : "ไม่มีเพิ่ม"}</option>
            {options.map((o) => <option key={o} value={o}>{i === 0 ? "ร่วมกับ" : "และ"} {POSITION_TH[o]}</option>)}
          </select>
        ))}
      </div>
    </div>
  );
}

/** หัวหน้าสาขา / หัวหน้าแผนก / หัวหน้างาน — handed out per branch. (Supervisors set in PERSONA count as หัวหน้างาน automatically.) */
function PositionsSection({ branches, staff, onSave, onSaveDept, onSaveExecs, execPeople }: { branches: BranchRow[]; staff: Array<{ id: number; name: string }>; onSaveExecs: (branchId: number, ids: number[], label: string) => Promise<boolean>; execPeople: Array<{ id: number; name: string }>; onSave: (branchId: number, position: string, ids: number[], label: string) => Promise<boolean>; onSaveDept: (branchId: number, department: string, position: string, ids: number[], label: string) => Promise<boolean> }) {
  return (
    <section className="card space-y-3" aria-label="ตำแหน่งผู้อนุมัติรายสาขา">
      <div>
        <h2 className="font-bold text-slate-800">ตำแหน่งผู้อนุมัติรายสาขา</h2>
        <p className="text-xs text-slate-500">กำหนดว่าใครอยู่ชั้นไหนของแต่ละสาขา คือ Area Manager (AM), Branch Manager (BM), Head of Department (HOD), Supervisor เพื่อใช้ในเกณฑ์อนุมัติด้านบน (Chief Executive Officer (CEO) และ C-level ตั้งจากป้ายผู้บริหารตามปกติ) Area Manager ที่ดูแลหลายสาขา เพิ่มชื่อในแต่ละสาขาที่ดูแล Supervisor ตั้งเองได้เหมือนตำแหน่งอื่น ไม่นับจากผังสายบังคับบัญชาโดยอัตโนมัติอีกแล้ว</p>
      </div>
      {branches.map((b) => (
        <div key={b.id} className="rounded-xl border border-slate-200 p-3 space-y-2">
          <div className="font-semibold text-slate-800">{b.name}</div>
          <BranchExecs branch={b} people={execPeople} onSave={onSaveExecs} />
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {BRANCH_POSITIONS.map((pos) => <HolderPicker key={pos} branch={b} pos={pos} staff={staff} onSave={onSave} />)}
          </div>
          {b.departments.length > 0 && (
            <div className="space-y-2 border-t border-slate-100 pt-2">
              <div className="text-sm font-medium text-slate-700">แยกตามแผนก <span className="text-xs font-normal text-slate-500">(แผนกจากผังองค์กรของสาขา · หัวหน้าที่ตั้งไว้ด้านบนนับทุกแผนก)</span></div>
              <div className="grid gap-3 md:grid-cols-2">
                {b.departments.map((d) => <DeptCard key={d.name} branch={b} dept={d} staff={staff} onSave={onSaveDept} />)}
              </div>
            </div>
          )}
        </div>
      ))}
    </section>
  );
}
function HolderPicker({ branch, pos, staff, onSave }: { branch: BranchRow; pos: "am" | "bh" | "dh" | "sup"; staff: Array<{ id: number; name: string }>; onSave: (branchId: number, position: string, ids: number[], label: string) => Promise<boolean> }) {
  const [ids, setIds] = useState<number[]>(branch.explicit[pos]);
  const [pick, setPick] = useState("");
  useEffect(() => setIds(branch.explicit[pos]), [branch.explicit[pos].join()]);   // eslint-disable-line react-hooks/exhaustive-deps
  const auto = pos === "sup" ? branch.positions.sup.filter((x) => !branch.explicit.sup.includes(x)) : [];
  const nameOf = (id: number) => staff.find((p) => p.id === id)?.name ?? `#${id}`;
  const dirty = ids.join() !== branch.explicit[pos].join();
  return (
    <div className="space-y-1.5 min-w-0">
      <div className="text-sm font-medium text-slate-700">{POSITION_TH[pos]}</div>
      <ul className="space-y-1">
        {ids.map((id) => <li key={id} className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-2 py-1 text-sm"><span className="break-words min-w-0">{nameOf(id)}</span><button type="button" aria-label="เอาออก" className="text-rose-500 px-1" onClick={() => setIds(ids.filter((x) => x !== id))}>×</button></li>)}
        {auto.map((id) => <li key={`a${id}`} className="flex items-center justify-between gap-2 rounded-lg bg-slate-50/60 px-2 py-1 text-sm text-slate-500"><span className="break-words min-w-0">{nameOf(id)}</span><span className="text-[11px]">จากผังสายบังคับบัญชา</span></li>)}
        {ids.length === 0 && auto.length === 0 && <li className="text-xs text-slate-400">ยังไม่ได้กำหนด</li>}
      </ul>
      <select className="input min-h-[40px] w-full text-sm" value={pick} onChange={(e) => { const v = Number(e.target.value); if (v && !ids.includes(v)) setIds([...ids, v]); setPick(""); }} aria-label={`เพิ่ม${POSITION_TH[pos]}`}>
        <option value="">+ เพิ่ม{POSITION_TH[pos]}…</option>
        {staff.filter((p) => !ids.includes(p.id)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <button type="button" className="btn-secondary min-h-[40px] w-full text-sm" disabled={!dirty} onClick={() => onSave(branch.id, pos, ids, `${POSITION_TH[pos]} ${branch.name}`)}>บันทึก</button>
    </div>
  );
}

/** One department of a branch (from the org chart): its หัวหน้าแผนก and หัวหน้างาน. */
function DeptCard({ branch, dept, staff, onSave }: { branch: BranchRow; dept: DeptRow; staff: Array<{ id: number; name: string }>; onSave: (branchId: number, department: string, position: string, ids: number[], label: string) => Promise<boolean> }) {
  const [dh, setDh] = useState<number[]>(dept.dh);
  const [sup, setSup] = useState<number[]>(dept.sup);
  useEffect(() => { setDh(dept.dh); setSup(dept.sup); }, [dept.dh.join(), dept.sup.join()]);   // eslint-disable-line react-hooks/exhaustive-deps
  const nameOf = (id: number) => staff.find((p) => p.id === id)?.name ?? `#${id}`;
  const Pick = ({ label, ids, set, orig, pos }: { label: string; ids: number[]; set: (x: number[]) => void; orig: number[]; pos: "dh" | "sup" }) => (
    <div className="space-y-1 min-w-0">
      <div className="text-xs font-medium text-slate-600">{label}</div>
      <ul className="space-y-1">
        {ids.map((id) => <li key={id} className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-2 py-1 text-sm"><span className="break-words min-w-0">{nameOf(id)}</span><button type="button" aria-label="เอาออก" className="text-rose-500 px-1" onClick={() => set(ids.filter((x) => x !== id))}>×</button></li>)}
        {ids.length === 0 && <li className="text-xs text-slate-400">ยังไม่ได้กำหนด</li>}
      </ul>
      <select className="input min-h-[40px] w-full text-sm" value="" onChange={(e) => { const v = Number(e.target.value); if (v && !ids.includes(v)) set([...ids, v]); }} aria-label={`เพิ่ม${label}`}>
        <option value="">+ เพิ่ม{label}…</option>
        {staff.filter((p) => !ids.includes(p.id)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <button type="button" className="btn-secondary min-h-[40px] w-full text-sm" disabled={ids.join() === orig.join()} onClick={() => onSave(branch.id, dept.name, pos, ids, `${label} แผนก${dept.name} ${branch.name}`)}>บันทึก</button>
    </div>
  );
  return (
    <div className="rounded-xl bg-slate-50/60 p-3 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-semibold text-slate-800">แผนก{dept.name}</div>
        {dept.suggested != null && !dh.includes(dept.suggested) && <button type="button" className="rounded-full border border-slate-300 px-2.5 py-0.5 text-[11px] text-slate-600" onClick={() => setDh([...dh, dept.suggested as number])}>ตั้งตามผัง: {nameOf(dept.suggested)}</button>}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Pick label="Head of Department (HOD)" ids={dh} set={setDh} orig={dept.dh} pos="dh" />
        <Pick label="Supervisor" ids={sup} set={setSup} orig={dept.sup} pos="sup" />
      </div>
    </div>
  );
}

/** The executives who act on this branch's PRs (owner 2026-12-10: each branch has its own). Empty = the executives of the same company; the top executive and the owner always can. */
function BranchExecs({ branch, people, onSave }: { branch: BranchRow; people: Array<{ id: number; name: string }>; onSave: (branchId: number, ids: number[], label: string) => Promise<boolean> }) {
  const [ids, setIds] = useState<number[]>(branch.execs);
  useEffect(() => setIds(branch.execs), [branch.execs.join()]);   // eslint-disable-line react-hooks/exhaustive-deps
  const nameOf = (id: number) => people.find((p) => p.id === id)?.name ?? `#${id}`;
  const dirty = ids.join() !== branch.execs.join();
  return (
    <div className="rounded-xl bg-violet-50/60 p-3 space-y-1.5">
      <div className="text-sm font-medium text-slate-700">ผู้บริหารที่อนุมัติของสาขานี้ <span className="text-xs font-normal text-slate-500">(เฉพาะคนเหล่านี้ + ผู้บริหารสูงสุด + เจ้าของระบบ · ว่าง = ผู้บริหารของบริษัทเดียวกับสาขา)</span></div>
      <ul className="flex flex-wrap gap-1.5">
        {ids.map((id) => <li key={id} className="flex items-center gap-1 rounded-full bg-white px-2.5 py-1 text-sm shadow-sm"><span>{nameOf(id)}</span><button type="button" aria-label="เอาออก" className="text-rose-500" onClick={() => setIds(ids.filter((x) => x !== id))}>×</button></li>)}
        {ids.length === 0 && <li className="text-xs text-slate-400">ยังไม่ได้กำหนด</li>}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        <select className="input min-h-[40px] !w-auto text-sm" value="" onChange={(e) => { const v = Number(e.target.value); if (v && !ids.includes(v)) setIds([...ids, v]); }} aria-label={`เพิ่มผู้บริหารของ${branch.name}`}>
          <option value="">+ เพิ่มผู้บริหาร…</option>
          {people.filter((p) => !ids.includes(p.id)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <button type="button" className="btn-secondary min-h-[40px] px-4 text-sm" disabled={!dirty} onClick={() => onSave(branch.id, ids, `ผู้บริหารของ ${branch.name}`)}>บันทึก</button>
      </div>
    </div>
  );
}


/** The always-current public link of the sheet: the page behind it reads the database every time it is opened. */
function ShareLink({ token, pinned, requestUnlock, onCreate, onRevoke }: { token: string | null; pinned: boolean; requestUnlock: (run: () => void) => void; onCreate: () => void; onRevoke: () => void }) {
  const [copied, setCopied] = useState(false);
  const url = token && typeof window !== "undefined" ? `${window.location.origin}${apiUrl(`/doa/${token}`)}` : "";
  const gated = (run: () => void) => () => (pinned ? run() : requestUnlock(run));
  return (
    <div className="space-y-2 rounded-2xl border border-slate-200 bg-slate-50/60 p-4 print:hidden">
      <div className="font-semibold text-slate-800">ลิงก์ดูอำนาจอนุมัติ (ไม่ต้องเข้าสู่ระบบ)</div>
      <p className="text-xs text-slate-500">ใครมีลิงก์ก็เปิดดูได้ ข้อมูลที่เห็นเป็นปัจจุบันเสมอ เมื่อแก้เกณฑ์หรือตำแหน่งแล้ว ไม่ต้องส่งลิงก์ใหม่ ถ้าลิงก์หลุดไปให้ปิดลิงก์แล้วสร้างใหม่</p>
      {token ? (
        <div className="flex flex-wrap items-center gap-2">
          <input readOnly className="input min-w-0 flex-1 text-xs" value={url} aria-label="ลิงก์ดูอำนาจอนุมัติ" onFocus={(e) => e.currentTarget.select()} />
          <button type="button" className="btn-secondary min-h-[44px] px-4 text-sm" onClick={async () => { try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* ignore */ } }}>{copied ? "คัดลอกแล้ว ✓" : "คัดลอกลิงก์"}</button>
          <button type="button" className="btn-sm is-ghost !text-rose-600" onClick={gated(() => { if (window.confirm("ปิดลิงก์นี้? คนที่มีลิงก์เดิมจะเปิดไม่ได้อีก")) onRevoke(); })}>ปิดลิงก์</button>
        </div>
      ) : <button type="button" className="btn-secondary min-h-[44px] px-5 text-sm" onClick={gated(onCreate)}>สร้างลิงก์ (ต้องใส่ PIN)</button>}
    </div>
  );
}

/** Which levels are told, one by one, about a PR waiting for approval. The branch's purchasing LINE group always gets the card (set under LINE destinations). */
function NotifyLevels({ levels, onSave }: { levels: Position[]; onSave: (levels: Position[]) => void }) {
  const ALL: Position[] = ["top", "exec", "am", "bh", "dh", "sup"];
  const toggle = (p: Position) => onSave(levels.includes(p) ? levels.filter((x) => x !== p) : [...levels, p]);
  return (
    <section className="card space-y-2" aria-label="ระดับที่รับแจ้งเตือนใบขอซื้อรออนุมัติ">
      <h2 className="font-bold text-slate-800">ระดับที่รับแจ้งเตือนใบขอซื้อรออนุมัติ</h2>
      <p className="text-xs text-slate-500">การ์ดแจ้งเตือนใบขอซื้อรออนุมัติจะส่งเข้ากลุ่มจัดซื้อของสาขาเสมอ และส่งรายบุคคลให้เฉพาะระดับที่เลือกไว้ด้านล่าง (เฉพาะคนที่มีสิทธิ์อนุมัติใบนั้น) การ์ดระบุสาขาที่ขอไว้ชัดเจน</p>
      <div className="flex flex-wrap gap-2">
        {ALL.map((p) => (
          <label key={p} className={`flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-sm ${levels.includes(p) ? "border-brand bg-brand/5 font-semibold" : "border-slate-200"}`}>
            <input type="checkbox" className="h-5 w-5" checked={levels.includes(p)} onChange={() => toggle(p)} />{POSITION_TH[p]}
          </label>
        ))}
      </div>
    </section>
  );
}
