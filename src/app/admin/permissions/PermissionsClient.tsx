"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { apiUrl } from "@/lib/url";
import PinPromptModal from "@/app/components/PinPromptModal";
import { POSITIONS, POSITION_TH, type Position } from "@/lib/approval-rule";
import type { PermDef, PosGrant, Decision } from "@/lib/permissions-catalog";

type Policies = Record<string, { configured: boolean; rows: Partial<Record<Position, PosGrant>> }>;
type Ov = { id: number; userId: number; userName: string; key: string; effect: "grant" | "deny"; limit: number | null; scope: "own_branch" | "all"; roundBound: boolean; reason: string; expiresAt: string | null; createdByName: string | null };
type Data = { permissions: PermDef[]; policies: Policies; overrides: Ov[]; staff: Array<{ id: number; name: string }> };
type Draft = Partial<Record<Position, { allowed: boolean; limit: string; scope: "own_branch" | "all"; roundBound: boolean }>>;
type PinRun = (pin: string) => Promise<{ ok: true } | { ok: false; message: string }>;
type Tab = "policy" | "overrides" | "report";

const SCOPE_TH = { own_branch: "เฉพาะสาขาที่ตนเองดูแล", all: "ทุกสาขา" } as const;
const baht = (n: number) => n.toLocaleString("th-TH");
const limitText = (d: PermDef, l: number | null) => (d.kind === "limit" ? (l == null ? "ไม่จำกัดวงเงิน" : `ไม่เกิน ${baht(l)} ${d.unit ?? ""}`) : "");

async function call(method: "GET" | "POST", qs: string, body?: unknown): Promise<{ ok: boolean; j: Record<string, unknown> }> {
  try {
    const r = await fetch(apiUrl(`/api/admin/permissions${qs}`), { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    return { ok: r.ok && j.ok !== false, j };
  } catch { return { ok: false, j: { message: "เชื่อมต่อไม่สำเร็จ" } }; }
}

export default function PermissionsClient() {
  const [data, setData] = useState<Data | null>(null);
  const [tab, setTab] = useState<Tab>("policy");
  const [sel, setSel] = useState<string>("leave.approve");
  const [draft, setDraft] = useState<Draft>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [ask, setAsk] = useState<{ title: string; run: PinRun } | null>(null);

  const load = useCallback(async () => {
    const r = await call("GET", "");
    if (r.ok) setData(r.j as unknown as Data); else setMsg({ ok: false, text: (r.j.message as string) ?? "โหลดข้อมูลไม่สำเร็จ" });
  }, []);
  useEffect(() => { load(); }, [load]);

  const def = data?.permissions.find((p) => p.key === sel);
  // the editor starts from what is saved for the chosen permission
  useEffect(() => {
    if (!data || !def) return;
    const rows = data.policies[def.key]?.rows ?? {};
    const d: Draft = {};
    for (const p of POSITIONS) { const r = rows[p]; d[p] = { allowed: !!r, limit: r?.limit != null ? String(r.limit) : "", scope: r?.scope ?? (p === "top" || p === "exec" ? "all" : "own_branch"), roundBound: !!r?.roundBound }; }
    setDraft(d);
  }, [data, def]);

  if (!data || !def) return <div className="card text-sm text-slate-500">{msg?.text ?? "กำลังโหลด…"}</div>;
  const groups = [...new Set(data.permissions.map((p) => p.group))];
  const pol = data.policies[def.key];

  function patch(p: Position, v: Partial<NonNullable<Draft[Position]>>) { setDraft({ ...draft, [p]: { ...(draft[p] as NonNullable<Draft[Position]>), ...v } }); }
  function save() {
    setAsk({ title: `บันทึกสิทธิ์ ${def!.labelTh}`, run: async (pin) => {
      const rows = Object.fromEntries(POSITIONS.map((p) => { const r = draft[p]!; return [p, { allowed: r.allowed, limit: r.limit.trim() === "" ? null : Number(r.limit), scope: r.scope, roundBound: r.roundBound }]; }));
      const r = await call("POST", "", { action: "save_policy", key: def!.key, pin, rows });
      if (!r.ok) return { ok: false, message: (r.j.message as string) ?? "ไม่สำเร็จ" };
      setMsg({ ok: true, text: `บันทึกสิทธิ์ ${def!.labelTh} แล้ว${def!.wired ? "" : " (ยังไม่มีผลกับระบบ จนกว่าจะเปิดใช้ในรอบถัดไป)"}` }); await load(); return { ok: true };
    } });
  }

  return (
    <div className="space-y-4">
      {msg && <div role="status" className={`rounded-xl border px-3 py-2 text-sm ${msg.ok ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-rose-200 bg-rose-50 text-rose-800"}`}>{msg.text}</div>}
      <div className="flex flex-wrap gap-2">
        {([["policy", "ตั้งสิทธิ์ตามตำแหน่ง"], ["overrides", `ข้อยกเว้นรายบุคคล (${data.overrides.length})`], ["report", "ตรวจสอบ"]] as Array<[Tab, string]>).map(([k, l]) => (
          <button key={k} type="button" onClick={() => setTab(k)} className={`min-h-[44px] rounded-full px-4 text-sm font-semibold ${tab === k ? "bg-brand text-white" : "bg-slate-100 text-slate-700"}`}>{l}</button>
        ))}
      </div>

      {tab === "policy" && (
        <div className="grid gap-4 lg:grid-cols-[18rem_1fr]">
          <nav className="card space-y-3 !p-3" aria-label="รายการสิทธิ์">
            {groups.map((g) => (
              <div key={g}>
                <div className="mb-1 text-[11px] font-bold uppercase tracking-wide text-slate-400">{g}</div>
                <ul className="space-y-1">
                  {data.permissions.filter((p) => p.group === g).map((p) => (
                    <li key={p.key}>
                      <button type="button" onClick={() => setSel(p.key)} className={`flex min-h-[44px] w-full items-center justify-between gap-2 rounded-xl px-3 text-left text-sm ${sel === p.key ? "bg-brand/10 font-semibold text-brand" : "hover:bg-slate-50"}`}>
                        <span>{p.labelTh}</span>
                        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] ${p.managedAt || data.policies[p.key]?.configured ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-500"}`}>{p.managedAt || (p.wired && data.policies[p.key]?.configured) ? "ใช้งานจริง" : data.policies[p.key]?.configured ? "บันทึกแล้ว" : "ยังไม่ตั้ง"}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>

          <section className="card space-y-3" aria-label={def.labelTh}>
            <div>
              <h2 className="text-lg font-bold text-slate-900">{def.labelTh}</h2>
              <p className="text-sm text-slate-600">{def.descTh}</p>
            </div>
            {!def.wired && <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">ตั้งและบันทึกไว้ล่วงหน้าได้ แต่ยังไม่มีผลกับระบบ ฟีเจอร์นี้ยังใช้กติกาเดิมอยู่ จะเปิดให้ใช้สิทธิ์ที่ตั้งไว้ในรอบถัดไป โดยค่าเริ่มต้นจะตรงกับกติกาเดิมก่อนเสมอ</div>}
            {def.managedAt ? (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">สิทธิ์นี้ใช้งานจริงแล้ว และตั้งที่เดียวกับที่เคยตั้ง <a className="font-semibold underline" href={apiUrl(def.managedAt.href)}>{def.managedAt.labelTh}</a></div>
            ) : (
              <>
                {!pol?.configured && <p className="text-xs text-slate-500">ยังไม่เคยบันทึก ระบบใช้กติกาเดิมของฟีเจอร์นี้ เมื่อบันทึกแล้ว ผู้อนุมัติต้องมีสิทธิ์ตามตำแหน่งที่ตั้งไว้ในหน้านี้ เพิ่มจากกติกาเดิม</p>}
                {pol?.configured && def.wired && <p className="text-xs text-emerald-700">สิทธิ์นี้มีผลกับระบบแล้ว ตำแหน่งที่ไม่ได้ติ๊กจะอนุมัติไม่ได้ และเกินวงเงินต้องให้ตำแหน่งที่สูงกว่าพิจารณา (เจ้าของระบบอนุมัติได้เสมอ)</p>}
                <ul className="space-y-2">
                  {POSITIONS.map((p) => {
                    const r = draft[p]; if (!r) return null;
                    return (
                      <li key={p} className={`rounded-xl border p-3 ${r.allowed ? "border-emerald-300 bg-emerald-50/40" : "border-slate-200"}`}>
                        <label className="flex min-h-[44px] items-center gap-3 text-sm font-semibold text-slate-800">
                          <input type="checkbox" className="h-6 w-6" checked={r.allowed} onChange={(e) => patch(p, { allowed: e.target.checked })} />
                          {POSITION_TH[p]}
                        </label>
                        {r.allowed && (
                          <div className="mt-2 space-y-2 pl-9">
                            {def.kind === "limit" && (
                              <div className="flex flex-wrap items-center gap-2 text-sm">
                                <span className="text-slate-600">ทำได้ไม่เกิน</span>
                                <input className="input !w-32 min-h-[44px] text-right" inputMode="decimal" placeholder="ไม่จำกัด" value={r.limit} onChange={(e) => patch(p, { limit: e.target.value.replace(/[^\d.]/g, "") })} aria-label={`วงเงินของ ${POSITION_TH[p]}`} />
                                <span className="text-slate-600">{def.unit} (ว่างไว้ = ไม่จำกัด)</span>
                              </div>
                            )}
                            {def.kind === "scope" && (
                              <label className="flex flex-wrap items-center gap-2 text-sm"><span className="text-slate-600">ครอบคลุม</span>
                                <select className="input !w-auto min-h-[44px]" value={r.scope} onChange={(e) => patch(p, { scope: e.target.value as "own_branch" | "all" })}>
                                  <option value="own_branch">{SCOPE_TH.own_branch}</option><option value="all">{SCOPE_TH.all}</option>
                                </select></label>
                            )}
                            {def.roundBoundCapable && (
                              <label className="flex items-start gap-2 text-sm text-slate-700"><input type="checkbox" className="mt-0.5 h-5 w-5" checked={r.roundBound} onChange={(e) => patch(p, { roundBound: e.target.checked })} />
                                <span>ดูได้เฉพาะรอบของตน เมื่อมีตำแหน่งสูงกว่าดำเนินการรายการนั้นแล้ว จะเข้าดูรายการนั้นไม่ได้อีก</span></label>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
                <div className="flex justify-end"><button type="button" className="btn-primary min-h-[44px] px-6" onClick={save}>บันทึกสิทธิ์นี้ (ใส่ PIN)</button></div>
              </>
            )}
          </section>
        </div>
      )}

      {tab === "overrides" && <Overrides data={data} onAsk={setAsk} onDone={async (t) => { setMsg({ ok: true, text: t }); await load(); }} />}
      {tab === "report" && <Report data={data} />}

      {ask && <PinPromptModal title={ask.title} description="ใส่ PIN 4 หลักของเจ้าของระบบเพื่อยืนยัน" submitLabel="ยืนยัน" onSubmit={ask.run} onClose={() => setAsk(null)} />}
    </div>
  );
}

function Overrides({ data, onAsk, onDone }: { data: Data; onAsk: (a: { title: string; run: PinRun }) => void; onDone: (t: string) => Promise<void> }) {
  const [userId, setUserId] = useState<number | "">("");
  const [key, setKey] = useState(data.permissions[0].key);
  const [effect, setEffect] = useState<"grant" | "deny">("grant");
  const [limit, setLimit] = useState("");
  const [scope, setScope] = useState<"own_branch" | "all">("own_branch");
  const [roundBound, setRoundBound] = useState(false);
  const [expires, setExpires] = useState("");
  const [reason, setReason] = useState("");
  const d = data.permissions.find((p) => p.key === key)!;
  const ready = userId !== "" && reason.trim().length >= 5 && (expires !== "" || (d.roundBoundCapable && roundBound));

  return (
    <div className="space-y-4">
      <section className="card space-y-3">
        <h2 className="font-bold text-slate-900">เพิ่มข้อยกเว้นรายบุคคล</h2>
        <p className="text-xs text-slate-500">ให้เพิ่มสิทธิ์ หรือห้ามสิทธิ์ของคนใดคนหนึ่งเป็นกรณีพิเศษ ต้องมีเหตุผล และต้องมีวันสิ้นสุด หรือจำกัดเฉพาะรอบของรายการ (เฉพาะสิทธิ์ที่รองรับ) การห้ามสิทธิ์มีผลเหนือสิทธิ์จากตำแหน่งเสมอ</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm"><span className="label">พนักงาน</span>
            <select className="input w-full min-h-[44px]" value={userId} onChange={(e) => setUserId(e.target.value === "" ? "" : Number(e.target.value))}><option value="">เลือกพนักงาน</option>{data.staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
          <label className="block text-sm"><span className="label">สิทธิ์</span>
            <select className="input w-full min-h-[44px]" value={key} onChange={(e) => { setKey(e.target.value); setRoundBound(false); }}>{data.permissions.map((p) => <option key={p.key} value={p.key}>{p.labelTh}</option>)}</select></label>
          <label className="block text-sm"><span className="label">ประเภท</span>
            <select className="input w-full min-h-[44px]" value={effect} onChange={(e) => setEffect(e.target.value as "grant" | "deny")}><option value="grant">ให้สิทธิ์เพิ่ม</option><option value="deny">ห้ามสิทธิ์</option></select></label>
          <label className="block text-sm"><span className="label">สิ้นสุดวันที่</span><input type="date" className="input w-full min-h-[44px]" value={expires} onChange={(e) => setExpires(e.target.value)} /></label>
          {effect === "grant" && d.kind === "limit" && <label className="block text-sm"><span className="label">วงเงินไม่เกิน ({d.unit}) ว่างไว้ = ไม่จำกัด</span><input className="input w-full min-h-[44px] text-right" inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value.replace(/[^\d.]/g, ""))} /></label>}
          {effect === "grant" && d.kind === "scope" && <label className="block text-sm"><span className="label">ครอบคลุม</span><select className="input w-full min-h-[44px]" value={scope} onChange={(e) => setScope(e.target.value as "own_branch" | "all")}><option value="own_branch">{SCOPE_TH.own_branch}</option><option value="all">{SCOPE_TH.all}</option></select></label>}
        </div>
        {effect === "grant" && d.roundBoundCapable && <label className="flex items-start gap-2 text-sm text-slate-700"><input type="checkbox" className="mt-0.5 h-5 w-5" checked={roundBound} onChange={(e) => setRoundBound(e.target.checked)} /><span>ดูได้เฉพาะรอบของรายการ (ไม่ต้องใส่วันสิ้นสุดก็ได้) เมื่อมีตำแหน่งสูงกว่าดำเนินการแล้วจะเข้าดูไม่ได้</span></label>}
        <label className="block text-sm"><span className="label">เหตุผล (อย่างน้อย 5 ตัวอักษร)</span><textarea className="input w-full" rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        <div className="flex justify-end"><button type="button" className="btn-primary min-h-[44px] px-6" disabled={!ready} onClick={() => onAsk({ title: "บันทึกข้อยกเว้น", run: async (pin) => {
          const r = await call("POST", "", { action: "add_override", pin, userId, key, effect, limit: effect === "grant" && d.kind === "limit" && limit !== "" ? Number(limit) : null, scope, roundBound: effect === "grant" && roundBound, reason, expiresAt: expires || null });
          if (!r.ok) return { ok: false, message: (r.j.message as string) ?? "ไม่สำเร็จ" };
          setReason(""); setExpires(""); setRoundBound(false); await onDone("บันทึกข้อยกเว้นแล้ว"); return { ok: true };
        } })}>บันทึกข้อยกเว้น (ใส่ PIN)</button></div>
      </section>

      <section className="card space-y-2">
        <h2 className="font-bold text-slate-900">ข้อยกเว้นที่ใช้อยู่</h2>
        {data.overrides.length === 0 ? <p className="text-sm text-slate-500">ยังไม่มีข้อยกเว้น</p> : (
          <ul className="space-y-2">
            {data.overrides.map((o) => {
              const od = data.permissions.find((p) => p.key === o.key);
              return (
                <li key={o.id} className="rounded-xl border border-slate-200 p-3 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-semibold text-slate-900">{o.userName}</div>
                    <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${o.effect === "deny" ? "bg-rose-100 text-rose-700" : "bg-emerald-100 text-emerald-800"}`}>{o.effect === "deny" ? "ห้ามสิทธิ์" : "ให้สิทธิ์เพิ่ม"}</span>
                  </div>
                  <div className="text-slate-700">{od?.labelTh ?? o.key}{o.effect === "grant" && od ? ` · ${limitText(od, o.limit)}${od.kind === "scope" ? SCOPE_TH[o.scope] : ""}` : ""}</div>
                  <div className="text-xs text-slate-500">เหตุผล: {o.reason}</div>
                  <div className="text-xs text-slate-500">{o.expiresAt ? `สิ้นสุด ${o.expiresAt}` : ""}{o.expiresAt && o.roundBound ? " · " : ""}{o.roundBound ? "ดูได้เฉพาะรอบของรายการ" : ""}{o.createdByName ? ` · บันทึกโดย ${o.createdByName}` : ""}</div>
                  <button type="button" className="mt-1 min-h-[44px] rounded-xl border border-rose-300 px-4 text-rose-700" onClick={() => onAsk({ title: "ยกเลิกข้อยกเว้น", run: async (pin) => {
                    const r = await call("POST", "", { action: "revoke_override", pin, id: o.id });
                    if (!r.ok) return { ok: false, message: (r.j.message as string) ?? "ไม่สำเร็จ" };
                    await onDone("ยกเลิกข้อยกเว้นแล้ว"); return { ok: true };
                  } })}>ยกเลิกข้อยกเว้น</button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

function Report({ data }: { data: Data }) {
  const [person, setPerson] = useState<number | "">("");
  const [eff, setEff] = useState<Array<{ def: PermDef; decision: Decision }> | null>(null);
  const [key, setKey] = useState(data.permissions[0].key);
  const [holders, setHolders] = useState<Array<{ userId: number; name: string; positions: Position[]; decision: Decision }> | null>(null);
  const defOf = useMemo(() => Object.fromEntries(data.permissions.map((p) => [p.key, p])), [data.permissions]);

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section className="card space-y-2">
        <h2 className="font-bold text-slate-900">คนนี้ทำอะไรได้บ้าง</h2>
        <select className="input w-full min-h-[44px]" value={person} onChange={async (e) => {
          const v = e.target.value === "" ? "" : Number(e.target.value); setPerson(v); setEff(null);
          if (v !== "") { const r = await call("GET", `?person=${v}`); if (r.ok) setEff(r.j.effective as typeof eff); }
        }}><option value="">เลือกพนักงาน</option>{data.staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
        {eff && (
          <ul className="space-y-1 text-sm">
            {eff.map(({ def, decision }) => (
              <li key={def.key} className="flex items-start justify-between gap-3 border-b border-slate-100 py-1.5 last:border-0">
                <span className={decision.allowed ? "text-slate-800" : "text-slate-400"}>{def.labelTh}</span>
                <span className="text-right text-xs text-slate-600">{decision.allowed ? [limitText(def, decision.limit), def.kind === "scope" ? SCOPE_TH[decision.scope] : "", decision.roundBound ? "เฉพาะรอบของตน" : ""].filter(Boolean).join(" · ") || "ทำได้" : decision.via.includes("deny") ? "ถูกห้าม" : "ไม่มีสิทธิ์"}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="text-[11px] text-slate-500">ผลคิดจากสิทธิ์ที่ตั้งไว้บนหน้านี้ รวมตำแหน่งที่ถืออยู่และข้อยกเว้น สิทธิ์ที่ยังไม่เปิดใช้ในฟีเจอร์ จะยังไม่มีผลกับระบบจริง</p>
      </section>
      <section className="card space-y-2">
        <h2 className="font-bold text-slate-900">สิทธิ์นี้ใครถือบ้าง</h2>
        <select className="input w-full min-h-[44px]" value={key} onChange={async (e) => {
          setKey(e.target.value); setHolders(null);
          const r = await call("GET", `?holders=${encodeURIComponent(e.target.value)}`); if (r.ok) setHolders(r.j.holders as typeof holders);
        }}>{data.permissions.map((p) => <option key={p.key} value={p.key}>{p.labelTh}</option>)}</select>
        <button type="button" className="btn-secondary min-h-[44px] px-4 text-sm" onClick={async () => { const r = await call("GET", `?holders=${encodeURIComponent(key)}`); if (r.ok) setHolders(r.j.holders as typeof holders); }}>ดูรายชื่อ</button>
        {holders && (holders.length === 0 ? <p className="text-sm text-slate-500">ยังไม่มีใครถือสิทธิ์นี้</p> : (
          <ul className="space-y-1 text-sm">
            {holders.map((h) => (
              <li key={h.userId} className="flex items-start justify-between gap-3 border-b border-slate-100 py-1.5 last:border-0">
                <span className="font-medium text-slate-800">{h.name}</span>
                <span className="text-right text-xs text-slate-600">{[h.decision.via.includes("super_admin") ? "เจ้าของระบบ" : h.positions.filter((p) => h.decision.via.includes(p)).map((p) => POSITION_TH[p]).join(", "), h.decision.via.includes("grant") ? "ข้อยกเว้น" : "", limitText(defOf[key], h.decision.limit)].filter(Boolean).join(" · ")}</span>
              </li>
            ))}
          </ul>
        ))}
      </section>
    </div>
  );
}
