"use client";

import { useCallback, useEffect, useState } from "react";
import { apiUrl } from "@/lib/url";
import { BRANCH_POSITIONS, MAX_ALTERNATIVES, MAX_SLOTS, POSITIONS, POSITION_TH, PRESETS, normalizeRule, parseRule, ruleText, type Position } from "@/lib/approval-rule";

type Rule = string;
type TierRow = { upTo: string; rule: Rule };
type Tier = { id: number | null; accountId: number | null; upTo: number | null; rule: Rule };
type Person = { id: number; name: string; role: string; cLevel: boolean; top: boolean };
type Account = { id: number; name: string; last4: string | null; purpose: string | null; ownTiers: Tier[]; approverIds: number[]; effective: Tier[] };
type Holders = Record<"am" | "bh" | "dh" | "sup", number[]>;
type DeptRow = { name: string; dh: number[]; sup: number[]; suggested: number | null };
type BranchRow = { id: number; name: string; tiers: Tier[]; positions: Holders; explicit: Holders; departments: DeptRow[]; execs: number[] };
type Snap = { limits: Record<"sup" | "dh" | "bh" | "am", number | null>; overQuotaRule: Rule; fundRule: Rule; quotesRequired: boolean; accounts: Account[]; globalTiers: Tier[]; defaultTiers: Tier[]; people: Person[]; executiveIds: number[]; branches: BranchRow[]; staff: Array<{ id: number; name: string }> };
const PURPOSE_TH: Record<string, string> = { savings: "บัญชีออม", working: "เงินหมุนเวียน", payroll_tax: "Payroll + ภาษี", procurement: "จัดซื้อ", other: "อื่นๆ" };
const baht = (n: number) => n.toLocaleString("th-TH");

async function call(method: string, body?: unknown): Promise<{ ok: boolean; j: Record<string, unknown> }> {
  try { const r = await fetch(apiUrl("/api/admin/accounta/authority"), { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined }); const j = await r.json().catch(() => ({})); return { ok: r.ok && j.ok !== false, j }; }
  catch { return { ok: false, j: { message: "เชื่อมต่อไม่สำเร็จ" } }; }
}

export default function AuthorityClient() {
  const [snap, setSnap] = useState<Snap | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = useCallback(async () => { const r = await call("GET"); if (r.ok) setSnap(r.j as unknown as Snap); else setMsg({ ok: false, text: (r.j.message as string) ?? "โหลดไม่สำเร็จ" }); }, []);
  useEffect(() => { load(); }, [load]);
  async function act(body: Record<string, unknown>, okText: string) { setMsg(null); const r = await call("POST", body); setMsg({ ok: r.ok, text: r.ok ? okText : (r.j.message as string) ?? "ไม่สำเร็จ" }); if (r.ok) await load(); return r.ok; }
  if (!snap) return <div className="card text-sm text-slate-500">กำลังโหลด…</div>;
  const execs = snap.people.filter((p) => p.cLevel || p.role === "super_admin" || p.top);

  return (
    <div className="space-y-4">
      {msg && <div role="status" className={`rounded-lg px-4 py-2 text-sm border ${msg.ok ? "bg-emerald-50 text-emerald-800 border-emerald-200" : "bg-rose-50 text-rose-800 border-rose-200"}`}>{msg.text}</div>}

      <section className="card space-y-2" aria-label="กฎเทียบใบเสนอราคา">
        <h2 className="font-bold text-slate-800">กฎเทียบใบเสนอราคา</h2>
        <label className="flex items-start gap-3 min-h-[44px] cursor-pointer">
          <input type="checkbox" className="mt-1 h-5 w-5" checked={snap.quotesRequired} onChange={(e) => act({ action: "set_quotes_required", value: e.target.checked }, e.target.checked ? "เปิดกฎเทียบใบเสนอราคาแล้ว" : "ปิดกฎเทียบใบเสนอราคาแล้ว")} />
          <span className="text-sm"><b>บังคับเทียบใบเสนอราคาอย่างน้อย 2 ราย</b> (ยกเว้นสินค้า/บริการที่มีเพียงรายเดียวในตลาด — ต้องระบุเหตุผล) ก่อนส่งบันทึกข้อความหรือใบขอซื้อ · ปิดชั่วคราวได้ถ้าติดขัดช่วงนำร่อง</span>
        </label>
      </section>

      <section className="card space-y-2" aria-label="ผู้บริหารสูงสุด">
        <h2 className="font-bold text-slate-800">ผู้บริหารสูงสุด</h2>
        <p className="text-xs text-slate-500">ผู้ที่ติ๊กไว้ อนุมัติแทน “ผู้บริหาร 2 คน” ได้คนเดียว และเป็นผู้เดียวที่กรอกช่อง “ผู้บริหารสูงสุด” ในเกณฑ์ได้ ถ้ายังไม่มีใครถูกติ๊ก เจ้าของระบบ (super admin) ทำหน้าที่แทนชั่วคราว</p>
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

      <LimitsSection limits={snap.limits} overQuotaRule={snap.overQuotaRule} fundRule={snap.fundRule} onSaveFund={(r) => act({ action: "set_fund_rule", rule: r }, "บันทึกเกณฑ์ในวงเงินที่เบิกไว้แล้ว")} onSaveLimits={(l) => act({ action: "set_limits", ...l }, "บันทึกวงเงินอนุมัติต่อตำแหน่งแล้ว")} onSaveRule={(r) => act({ action: "set_over_quota_rule", rule: r }, "บันทึกเกณฑ์เมื่อเกินโควตาแล้ว")} />

      <PositionsSection branches={snap.branches} staff={snap.staff} onSave={(branchId, position, ids, label) => act({ action: "set_positions", branchId, position, userIds: ids }, `บันทึก${label}แล้ว`)} onSaveExecs={(branchId, ids, label) => act({ action: "set_branch_execs", branchId, userIds: ids }, `บันทึก${label}แล้ว`)} execPeople={execs.map((p) => ({ id: p.id, name: p.name }))} onSaveDept={(branchId, department, position, ids, label) => act({ action: "set_dept_positions", branchId, department, position, userIds: ids }, `บันทึก${label}แล้ว`)} />

      <BranchTiersSection branches={snap.branches} fallback={snap.globalTiers.length ? snap.globalTiers : snap.defaultTiers} onSave={(branchId, t, name) => act({ action: "set_branch_tiers", branchId, tiers: t }, `บันทึกขั้นอนุมัติของ ${name} แล้ว`)} onCopy={(from, to, toName) => act({ action: "copy_branch_tiers", fromBranchId: from, toBranchId: to }, `คัดลอกขั้นอนุมัติมาที่ ${toName} แล้ว`)} />

      <TierSection title="ค่าเริ่มต้นทั้งบริษัท" hint="ใช้กับใบขอซื้อที่ไม่ระบุบัญชี หรือบัญชีที่ไม่ได้ตั้งขั้นเอง" tiers={snap.globalTiers} fallback={snap.defaultTiers} onSave={(t) => act({ action: "set_tiers", accountId: null, tiers: t }, "บันทึกค่าเริ่มต้นแล้ว")} />

      {snap.accounts.map((a) => (
        <section key={a.id} className="space-y-3">
          <TierSection title={`${a.name}${a.last4 ? ` · ${a.last4}` : ""}${a.purpose ? ` · ${PURPOSE_TH[a.purpose]}` : ""}`} hint="ขั้นของบัญชีนี้โดยเฉพาะ (ว่าง = ใช้ค่าเริ่มต้นทั้งบริษัท)" tiers={a.ownTiers} fallback={a.effective} onSave={(t) => act({ action: "set_tiers", accountId: a.id, tiers: t }, `บันทึกขั้นอนุมัติของ ${a.name} แล้ว`)} />
          <ApproverBox account={a} execs={execs} onSave={(ids) => act({ action: "set_approvers", accountId: a.id, userIds: ids }, `บันทึกผู้อนุมัติประจำ ${a.name} แล้ว`)} />
        </section>
      ))}
      {snap.accounts.length === 0 && <div className="card text-sm text-slate-600">ยังไม่มีบัญชีธนาคารในระบบ — เพิ่มที่ <a className="text-brand underline" href={apiUrl("/admin/accounta/cash-accounts")}>ช่องทางการเงิน / บัญชี</a> (ประเภทธนาคาร) ก่อน</div>}
    </div>
  );
}

/** Per-branch tiers (owner 2026-12-24): amount ceilings and who may approve within each; a branch may copy another branch's set. */
function BranchTiersSection({ branches, fallback, onSave, onCopy }: { branches: BranchRow[]; fallback: Tier[]; onSave: (branchId: number, t: Array<{ upTo: number | null; rule: Rule }>, name: string) => Promise<boolean>; onCopy: (from: number, to: number, toName: string) => Promise<boolean> }) {
  return (
    <section className="space-y-3" aria-label="ขั้นอนุมัติรายสาขา">
      <div className="card space-y-1">
        <h2 className="font-bold text-slate-800">ยอดเงินและผู้มีสิทธิ์อนุมัติ แยกตามสาขา</h2>
        <p className="text-xs text-slate-500">ตั้งแต่ละสาขาว่า ยอดไม่เกินเท่าไรใครอนุมัติได้ เช่น ไม่เกิน 1,000 บาท หัวหน้าสาขาอนุมัติได้เอง สาขาที่ยังไม่ได้ตั้งจะใช้ค่าเริ่มต้นทั้งบริษัท · วงเงินต่อครั้งตามตำแหน่งด้านบนยังใช้ควบคู่กันเหมือนเดิม · ตั้งสาขาหนึ่งเสร็จแล้วใช้ปุ่ม “คัดลอกจากสาขา” ไปสาขาอื่นได้</p>
      </div>
      {branches.map((b) => (
        <TierSection key={b.id} title={b.name} hint="ขั้นอนุมัติของสาขานี้ (ว่าง = ใช้ค่าเริ่มต้นทั้งบริษัท)" tiers={b.tiers} fallback={fallback} onSave={(t) => onSave(b.id, t, b.name)}
          extra={<CopyFrom branches={branches.filter((o) => o.id !== b.id && o.tiers.length > 0)} onCopy={(from) => onCopy(from, b.id, b.name)} />} />
      ))}
    </section>
  );
}
function CopyFrom({ branches, onCopy }: { branches: BranchRow[]; onCopy: (from: number) => Promise<boolean> }) {
  const [from, setFrom] = useState("");
  if (!branches.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
      <select className="input min-h-[44px] !w-auto text-sm" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="คัดลอกขั้นอนุมัติจากสาขา">
        <option value="">คัดลอกจากสาขา…</option>
        {branches.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </select>
      <button type="button" className="btn-secondary min-h-[44px] px-4 text-sm" disabled={!from} onClick={async () => { if (confirm("การคัดลอกจะแทนที่ขั้นอนุมัติเดิมของสาขานี้ ต้องการทำต่อหรือไม่")) { if (await onCopy(Number(from))) setFrom(""); } }}>คัดลอก</button>
    </div>
  );
}

/** The usual delegation-of-authority ladder (owner 2026-12-24): each step is "this position, or anyone above it"; above 10,000 a C-level together with the CEO. */
const DOA_LADDER: TierRow[] = [
  { upTo: "1000", rule: "sup|bh|am|exec" }, { upTo: "2000", rule: "bh|am|exec" }, { upTo: "5000", rule: "am|exec" },
  { upTo: "10000", rule: "exec" }, { upTo: "20000", rule: "top+exec" }, { upTo: "", rule: "top+exec" }
];

function TierSection({ title, hint, tiers, fallback, onSave, extra }: { title: string; hint: string; tiers: Tier[]; fallback: Tier[]; onSave: (t: Array<{ upTo: number | null; rule: Rule }>) => Promise<boolean>; extra?: React.ReactNode }) {
  const init = (): TierRow[] => tiers.map((t) => ({ upTo: t.upTo == null ? "" : String(t.upTo), rule: t.rule }));
  const [rows, setRows] = useState<TierRow[]>(init);
  useEffect(() => setRows(init()), [JSON.stringify(tiers)]);   // eslint-disable-line react-hooks/exhaustive-deps
  const set = (i: number, p: Partial<TierRow>) => setRows((r) => r.map((x, k) => (k === i ? { ...x, ...p } : x)));
  const last = rows.length - 1;
  const parsed = rows.map((r, i) => ({ upTo: i === last ? null : Number(r.upTo.replace(/,/g, "")), rule: r.rule }));
  const valid = rows.length === 0 || parsed.every((r, i) => (i === last ? true : r.upTo != null && r.upTo > 0 && Number.isFinite(r.upTo) && (i === 0 || r.upTo > (parsed[i - 1].upTo as number))));
  const shown = rows.length ? null : fallback;
  return (
    <div className="card space-y-3">
      <div><h2 className="font-bold text-slate-800 break-words">{title}</h2><p className="text-xs text-slate-500">{hint}</p></div>
      {shown && <ul className="text-sm text-slate-600 space-y-0.5">{shown.map((t, i) => <li key={i}>{t.upTo == null ? (shown.length > 1 ? "ยอดที่เกินนั้น" : "ทุกยอด") : `ยอดไม่เกิน ฿${baht(t.upTo)}`}: <b>{ruleText(t.rule)}</b> <span className="text-xs text-slate-400">(ค่าที่ใช้อยู่)</span></li>)}</ul>}
      {rows.map((r, i) => (
        <div key={i} className="grid gap-2 grid-cols-1 sm:grid-cols-[15rem_1fr_auto] items-center rounded-xl border border-slate-200 p-2">
          {i === last ? <div className="text-sm text-slate-700 px-2">{rows.length > 1 ? "ยอดที่เกินขั้นก่อนหน้า" : "ทุกยอด"}</div>
            : <label className="flex items-center gap-2 text-sm"><span className="text-slate-600 whitespace-nowrap">ยอดไม่เกิน ฿</span><input className="input min-h-[44px] w-full min-w-0 flex-1 text-right" inputMode="decimal" value={r.upTo} onChange={(e) => set(i, { upTo: e.target.value.replace(/[^\d.,]/g, "") })} aria-label="ยอดสูงสุดของขั้น" /></label>}
          <RulePicker value={r.rule} onChange={(rule) => set(i, { rule })} />
          <button type="button" className="min-h-[44px] px-3 text-sm text-rose-600 justify-self-end" onClick={() => setRows(rows.filter((_, k) => k !== i))}>ลบขั้น</button>
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-secondary min-h-[44px] px-4 text-sm" onClick={() => setRows(DOA_LADDER.map((r) => ({ ...r })))}>ใส่ขั้นตามตารางอำนาจอนุมัติมาตรฐาน</button>
        <button type="button" className="btn-secondary min-h-[44px] px-4 text-sm" disabled={rows.length >= 8} onClick={() => setRows(rows.length === 0 ? [{ upTo: "", rule: "exec+exec|top" }] : [...rows.slice(0, -1), { upTo: "", rule: rows[last].rule }, { upTo: "", rule: rows[last].rule }].map((x, i, a) => ({ ...x, upTo: i === a.length - 1 ? "" : x.upTo })))}>+ เพิ่มขั้น</button>
        <button type="button" className="btn-primary min-h-[44px] px-5 text-sm" disabled={!valid} onClick={() => onSave(parsed)}>{rows.length === 0 ? "ใช้ค่าเริ่มต้น (ล้างขั้นที่ตั้งเอง)" : "บันทึก"}</button>
      </div>
      {extra}
      {!valid && <p className="text-xs text-rose-700">ยอดของแต่ละขั้นต้องเป็นตัวเลขและเพิ่มขึ้นตามลำดับ (ขั้นสุดท้ายไม่ต้องใส่ยอด)</p>}
    </div>
  );
}

function ApproverBox({ account, execs, onSave }: { account: Account; execs: Person[]; onSave: (ids: number[]) => Promise<boolean> }) {
  const [ids, setIds] = useState<number[]>(account.approverIds);
  useEffect(() => setIds(account.approverIds), [account.approverIds.join()]);   // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (id: number) => setIds((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  return (
    <div className="card space-y-2">
      <h3 className="font-semibold text-slate-800 text-sm">ผู้อนุมัติประจำบัญชี {account.name}</h3>
      <p className="text-xs text-slate-500">ใช้กับขั้นที่เป็น “ผู้บริหาร 1 คน”: ถ้าเลือกไว้ เฉพาะคนเหล่านี้อนุมัติได้ (เช่น ผู้บริหารฝั่งจัดซื้อ KBANK) ถ้าไม่เลือก ผู้บริหารคนใดก็ได้</p>
      <ul className="grid gap-2 sm:grid-cols-2">
        {execs.map((p) => <li key={p.id}><label className={`flex items-center gap-3 rounded-xl border px-3 py-2 min-h-[44px] cursor-pointer ${ids.includes(p.id) ? "border-brand bg-brand/5" : "border-slate-200"}`}><input type="checkbox" checked={ids.includes(p.id)} onChange={() => toggle(p.id)} /><span className="text-sm break-words">{p.name}</span></label></li>)}
      </ul>
      <button type="button" className="btn-secondary min-h-[44px] px-4 text-sm" onClick={() => onSave(ids)}>บันทึกผู้อนุมัติประจำบัญชี</button>
    </div>
  );
}


/** Pick a rule: a ready-made one, or build your own — alternatives ("หรือ") of position slots ("ร่วมกับ"). */
function RulePicker({ value, onChange }: { value: Rule; onChange: (r: Rule) => void }) {
  const norm = normalizeRule(value) ?? value;
  const preset = PRESETS.find((p) => p.spec === norm);
  const [custom, setCustom] = useState(!preset);
  const alts: Position[][] = parseRule(norm) ?? [["exec"]];
  const write = (a: Position[][]) => onChange(a.map((x) => x.join("+")).join("|"));
  const setSlot = (ai: number, si: number, p: Position) => write(alts.map((a, i) => (i === ai ? a.map((x, k) => (k === si ? p : x)) : a)));
  return (
    <div className="space-y-2 min-w-0">
      <select className="input min-h-[44px] w-full text-sm" value={custom ? "__custom" : norm} onChange={(e) => { if (e.target.value === "__custom") setCustom(true); else { setCustom(false); onChange(e.target.value); } }} aria-label="เกณฑ์อนุมัติ">
        {PRESETS.map((p) => <option key={p.spec} value={p.spec}>{p.label}</option>)}
        <option value="__custom">กำหนดเอง…</option>
      </select>
      {custom && (
        <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/60 p-3 space-y-2">
          {alts.map((a, ai) => (
            <div key={ai} className="space-y-1.5">
              {ai > 0 && <div className="text-center text-xs font-semibold text-slate-400">— หรือ —</div>}
              <div className="flex flex-wrap items-center gap-1.5">
                {a.map((p, si) => (
                  <span key={si} className="inline-flex items-center gap-1">
                    {si > 0 && <span className="text-xs text-slate-500">ร่วมกับ</span>}
                    <select className="input min-h-[40px] !w-auto text-sm" value={p} onChange={(e) => setSlot(ai, si, e.target.value as Position)} aria-label="ตำแหน่งผู้อนุมัติ">
                      {POSITIONS.map((k) => <option key={k} value={k}>{POSITION_TH[k]} 1 คน</option>)}
                    </select>
                    {a.length > 1 && <button type="button" aria-label="เอาช่องนี้ออก" className="px-1.5 text-rose-500" onClick={() => write(alts.map((x, i) => (i === ai ? x.filter((_, k) => k !== si) : x)))}>×</button>}
                  </span>
                ))}
                {a.length < MAX_SLOTS && <button type="button" className="rounded-lg border border-slate-300 px-2 py-1 text-xs text-slate-600" onClick={() => write(alts.map((x, i) => (i === ai ? [...x, "exec" as Position] : x)))}>+ ร่วมกับอีกตำแหน่ง</button>}
                {alts.length > 1 && <button type="button" className="ml-auto text-xs text-rose-600" onClick={() => write(alts.filter((_, i) => i !== ai))}>ลบทางเลือกนี้</button>}
              </div>
            </div>
          ))}
          {alts.length < MAX_ALTERNATIVES && <button type="button" className="rounded-lg border border-slate-300 px-2 py-1 text-xs text-slate-600" onClick={() => write([...alts, ["exec"]])}>+ เพิ่มทางเลือก (หรือ)</button>}
        </div>
      )}
      <p className="text-xs text-slate-500">ความหมาย: <b>{ruleText(norm)}</b></p>
    </div>
  );
}

/** หัวหน้าสาขา / หัวหน้าแผนก / หัวหน้างาน — handed out per branch. (Supervisors set in PERSONA count as หัวหน้างาน automatically.) */
function PositionsSection({ branches, staff, onSave, onSaveDept, onSaveExecs, execPeople }: { branches: BranchRow[]; staff: Array<{ id: number; name: string }>; onSaveExecs: (branchId: number, ids: number[], label: string) => Promise<boolean>; execPeople: Array<{ id: number; name: string }>; onSave: (branchId: number, position: string, ids: number[], label: string) => Promise<boolean>; onSaveDept: (branchId: number, department: string, position: string, ids: number[], label: string) => Promise<boolean> }) {
  return (
    <section className="card space-y-3" aria-label="ตำแหน่งผู้อนุมัติรายสาขา">
      <div>
        <h2 className="font-bold text-slate-800">ตำแหน่งผู้อนุมัติรายสาขา</h2>
        <p className="text-xs text-slate-500">กำหนดว่าใครอยู่ชั้นไหนของแต่ละสาขา คือ ผู้จัดการเขต (Area Manager) หัวหน้าสาขา (Branch Manager) หัวหน้าแผนก (Department Head) หัวหน้างาน (Supervisor) เพื่อใช้ในเกณฑ์อนุมัติด้านล่าง (ผู้บริหารสูงสุด (CEO) / ผู้บริหาร (C-level) ตั้งจากป้ายผู้บริหารตามปกติ) ผู้จัดการเขตที่ดูแลหลายสาขา เพิ่มชื่อในแต่ละสาขาที่ดูแล หัวหน้างานที่ตั้งในผังสายบังคับบัญชา (PERSONA) นับเป็นหัวหน้างานให้อัตโนมัติ</p>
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

/** What each branch-level position may approve on ONE PR, and the rule a PR beyond its quota must meet. */
function LimitsSection({ limits, overQuotaRule, fundRule, onSaveFund, onSaveLimits, onSaveRule }: { limits: Record<"sup" | "dh" | "bh", number | null>; overQuotaRule: Rule; fundRule: Rule; onSaveFund: (r: Rule) => Promise<boolean>; onSaveLimits: (l: Record<"sup" | "dh" | "bh", number | null>) => Promise<boolean>; onSaveRule: (r: Rule) => Promise<boolean> }) {
  const init = () => ({ sup: limits.sup == null ? "" : String(limits.sup), dh: limits.dh == null ? "" : String(limits.dh), bh: limits.bh == null ? "" : String(limits.bh) });
  const [v, setV] = useState(init);
  const [rule, setRule] = useState<Rule>(overQuotaRule);
  const [fund, setFund] = useState<Rule>(fundRule);
  useEffect(() => { setV(init()); setRule(overQuotaRule); setFund(fundRule); }, [limits.sup, limits.dh, limits.bh, overQuotaRule, fundRule]);   // eslint-disable-line react-hooks/exhaustive-deps
  const num = (s: string) => { const n = Number(s.replace(/,/g, "").trim()); return s.trim() === "" || !Number.isFinite(n) || n <= 0 ? null : n; };
  const cur = { sup: num(v.sup), dh: num(v.dh), bh: num(v.bh) };
  const dirty = cur.sup !== limits.sup || cur.dh !== limits.dh || cur.bh !== limits.bh;
  return (
    <section className="card space-y-3" aria-label="วงเงินอนุมัติต่อตำแหน่งและเกณฑ์เมื่อเกินโควตา">
      <div>
        <h2 className="font-bold text-slate-800">วงเงินอนุมัติต่อครั้งตามตำแหน่ง</h2>
        <p className="text-xs text-slate-500">ตำแหน่งนั้นอนุมัติใบขอซื้อได้ไม่เกินยอดนี้ต่อใบ (เว้นว่าง = ไม่จำกัด) ผู้บริหารและผู้บริหารสูงสุดไม่จำกัดวงเงิน ตอนอนุมัติ ผู้อนุมัติเลือก “ในฐานะ” ตำแหน่งที่ถือและวงเงินพอ ลายเซ็นหนึ่งครั้งนับเป็นหนึ่งตำแหน่ง คนเดียวไม่เติมสองช่อง และผลจะบันทึกไว้ในใบ</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        {(["sup", "dh", "bh"] as const).map((p) => (
          <label key={p} className="block text-sm"><span className="font-medium text-slate-700">{POSITION_TH[p]} อนุมัติได้ไม่เกิน (บาท)</span>
            <input className="input mt-1" inputMode="numeric" placeholder="ไม่จำกัด" value={v[p]} onChange={(e) => setV({ ...v, [p]: e.target.value })} />
          </label>
        ))}
      </div>
      <button type="button" className="btn-secondary min-h-[44px] px-4 text-sm" disabled={!dirty} onClick={() => onSaveLimits(cur)}>บันทึกวงเงิน</button>

      <div className="border-t border-slate-100 pt-3 space-y-2">
        <h3 className="font-semibold text-slate-800">เกณฑ์เมื่อเกินโควตา</h3>
        <p className="text-xs text-slate-500">ใบขอซื้อที่เกินงบคงเหลือของหมวด หรือเกินโควตาวัตถุดิบประจำเดือน ต้องผ่านเกณฑ์นี้ <b>แทน</b> เกณฑ์ตามช่วงยอดเงินด้านล่าง ส่วนใบที่อยู่ในโควตาใช้เกณฑ์ตามช่วงยอดเงินตามปกติ</p>
        <RulePicker value={rule} onChange={setRule} />
        <button type="button" className="btn-secondary min-h-[44px] px-4 text-sm" disabled={normalizeRule(rule) === normalizeRule(overQuotaRule)} onClick={() => onSaveRule(rule)}>บันทึกเกณฑ์เมื่อเกินโควตา</button>
      </div>

      <div className="border-t border-slate-100 pt-3 space-y-2">
        <h3 className="font-semibold text-slate-800">เกณฑ์อนุมัติจ่ายในวงเงินที่เบิกไว้</h3>
        <p className="text-xs text-slate-500">ใบขอซื้อที่จ่ายจากบัญชีที่ได้รับเงินโอนเติมรายสัปดาห์ และยอดไม่เกินเงินที่เหลืออยู่ในบัญชีนั้น (และไม่เกินโควตา) ใช้เกณฑ์นี้แทนเกณฑ์ตามช่วงยอดเงิน เช่น ให้หัวหน้าสาขาหรือหัวหน้าแผนกอนุมัติจ่ายเองได้ ยังอยู่ภายใต้วงเงินต่อตำแหน่งด้านบน ใบที่เกินเงินที่เบิกไว้กลับไปใช้เกณฑ์ตามช่วงยอดเงิน</p>
        <RulePicker value={fund} onChange={setFund} />
        <button type="button" className="btn-secondary min-h-[44px] px-4 text-sm" disabled={normalizeRule(fund) === normalizeRule(fundRule)} onClick={() => onSaveFund(fund)}>บันทึกเกณฑ์ในวงเงินที่เบิกไว้</button>
      </div>
    </section>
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
        <Pick label="หัวหน้าแผนก" ids={dh} set={setDh} orig={dept.dh} pos="dh" />
        <Pick label="หัวหน้างาน" ids={sup} set={setSup} orig={dept.sup} pos="sup" />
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
