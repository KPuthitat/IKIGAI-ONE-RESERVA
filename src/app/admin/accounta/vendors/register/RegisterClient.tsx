"use client";

import { useMemo, useState } from "react";
import { apiUrl } from "@/lib/url";
import { CHECKLIST_QUESTIONS, DAY_NAMES, EMPTY_CHECKLIST, INVOICE_TYPES, PAY_METHODS, checklistSummary, type Checklist, type VendorRegistration } from "@/lib/vendor-checklist-shared";

const STATUS_LABEL = { draft: "กรอกยังไม่ครบ", pending: "รออนุมัติ", approved: "อนุมัติแล้ว" } as const;
const STATUS_CLS = { draft: "bg-slate-100 text-slate-600", pending: "bg-amber-50 text-amber-700 border border-amber-200", approved: "bg-emerald-50 text-emerald-700 border border-emerald-200" } as const;

type Form = { vendorId: number | null; name: string; taxId: string; category: string; contact: string; c: Checklist };
const blank = (): Form => ({ vendorId: null, name: "", taxId: "", category: "", contact: "", c: { ...EMPTY_CHECKLIST, payMethods: [], deliveryDays: [] } });

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return <button type="button" aria-pressed={on} onClick={onClick} className={`chip ${on ? "chip-active" : ""}`}>{children}</button>;
}
function Q({ n, title, done, children }: { n: number; title: string; done: boolean; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-[var(--card-border)] px-3 py-2.5 space-y-1.5">
      <div className="text-sm font-semibold text-slate-800"><span className={`inline-block w-5 h-5 rounded-full text-[11px] text-center leading-5 mr-1.5 ${done ? "bg-emerald-500 text-white" : "bg-slate-200 text-slate-600"}`}>{n}</span>{title}</div>
      <div className="flex flex-wrap items-center gap-1.5">{children}</div>
    </div>
  );
}

export default function RegisterClient({ initial, canApprove }: { initial: VendorRegistration[]; canApprove: boolean }) {
  const [vendors, setVendors] = useState(initial);
  const [form, setForm] = useState<Form | null>(null);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<"all" | "todo" | "pending">("all");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const answered = useMemo(() => {
    if (!form) return 0;
    const c = form.c;
    return [c.vat != null, c.creditDays != null, c.payMethods.length > 0, c.invoiceType != null, c.billWithGoods != null, c.docsOnline != null, c.deliveryDays.length > 0, c.leadDays != null].filter(Boolean).length;
  }, [form]);

  const shown = vendors.filter((v) => (!q.trim() || v.name.toLowerCase().includes(q.toLowerCase()) || (v.taxId ?? "").includes(q.trim()))
    && (filter === "all" || (filter === "todo" ? v.status == null || v.status === "draft" : v.status === "pending")));
  const counts = { todo: vendors.filter((v) => v.status == null || v.status === "draft").length, pending: vendors.filter((v) => v.status === "pending").length };

  const set = (patch: Partial<Checklist>) => setForm((f) => (f ? { ...f, c: { ...f.c, ...patch } } : f));
  const toggle = <T,>(arr: T[], v: T) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);

  async function post(body: unknown): Promise<boolean> {
    setBusy(true); setMsg(null);
    const r = await fetch(apiUrl("/api/accounta/vendors/registration"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok || !j.ok) { setMsg({ ok: false, text: j.message ?? "บันทึกไม่สำเร็จ" }); return false; }
    setVendors(j.vendors);
    return true;
  }
  async function save() {
    if (!form || !form.name.trim()) return;
    const ok = await post({ vendorId: form.vendorId, name: form.name, taxId: form.taxId || null, category: form.category || null, contact: form.contact || null, checklist: form.c });
    if (ok) { setMsg({ ok: true, text: answered === CHECKLIST_QUESTIONS ? (canApprove ? "บันทึกและอนุมัติเรียบร้อยแล้ว" : "บันทึกแล้ว ส่งให้ผู้ดูแลระบบอนุมัติ") : "บันทึกแบบร่างแล้ว (ยังตอบไม่ครบ 8 ข้อ)" }); setForm(null); }
  }
  const edit = (v: VendorRegistration) => setForm({ vendorId: v.id, name: v.name, taxId: v.taxId ?? "", category: v.category ?? "", contact: v.contact ?? "", c: { ...v.checklist, payMethods: [...v.checklist.payMethods], deliveryDays: [...v.checklist.deliveryDays] } });

  return (
    <div className="space-y-4">
      {msg && <div className={`card text-sm ${msg.ok ? "text-emerald-700" : "text-rose-700"}`}>{msg.text}</div>}

      {form ? (
        <section className="card space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h2 className="font-bold text-slate-800">{form.vendorId ? "รายการตรวจสอบของคู่ค้า" : "ลงทะเบียนคู่ค้าใหม่"}</h2>
            <span className={`text-xs font-semibold ${answered === CHECKLIST_QUESTIONS ? "text-emerald-700" : "text-slate-500"}`}>ตอบแล้ว {answered} / {CHECKLIST_QUESTIONS} ข้อ</span>
          </div>
          <div className="grid sm:grid-cols-2 gap-2">
            <input className="input" value={form.name} placeholder="ชื่อบริษัท / ร้าน" onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <input className="input" value={form.taxId} inputMode="numeric" maxLength={20} placeholder="เลขผู้เสียภาษี 13 หลัก (ถ้ามี)" onChange={(e) => setForm({ ...form, taxId: e.target.value })} />
            <input className="input" value={form.category} placeholder="หมวดสินค้า/บริการ (ถ้ามี)" onChange={(e) => setForm({ ...form, category: e.target.value })} />
            <input className="input" value={form.contact} placeholder="ผู้ติดต่อ / เบอร์โทร (ถ้ามี)" onChange={(e) => setForm({ ...form, contact: e.target.value })} />
          </div>

          <Q n={1} title="มี VAT ไหม" done={form.c.vat != null}>
            <Chip on={form.c.vat === "yes"} onClick={() => set({ vat: "yes" })}>มี VAT</Chip><Chip on={form.c.vat === "no"} onClick={() => set({ vat: "no" })}>ไม่มี VAT</Chip>
          </Q>
          <Q n={2} title="เครดิตไหม" done={form.c.creditDays != null}>
            <Chip on={form.c.creditDays === 0} onClick={() => set({ creditDays: 0 })}>ไม่มีเครดิต (จ่ายทันที)</Chip>
            {[7, 15, 30, 45, 60].map((d) => <Chip key={d} on={form.c.creditDays === d} onClick={() => set({ creditDays: d })}>{d} วัน</Chip>)}
            <input className="input !w-24 !py-1 text-sm" type="number" min={0} max={365} placeholder="อื่นๆ (วัน)" value={form.c.creditDays != null && ![0, 7, 15, 30, 45, 60].includes(form.c.creditDays) ? form.c.creditDays : ""}
              onChange={(e) => set({ creditDays: e.target.value === "" ? null : Math.max(0, Math.min(365, Math.round(Number(e.target.value)))) })} />
          </Q>
          <Q n={3} title="ชำระยังไง (เลือกได้หลายแบบ)" done={form.c.payMethods.length > 0}>
            {(Object.keys(PAY_METHODS) as Array<keyof typeof PAY_METHODS>).map((m) => <Chip key={m} on={form.c.payMethods.includes(m)} onClick={() => set({ payMethods: toggle(form.c.payMethods, m) })}>{PAY_METHODS[m]}</Chip>)}
          </Q>
          <Q n={4} title="ออกบิลแบบไหน" done={form.c.invoiceType != null}>
            {(Object.keys(INVOICE_TYPES) as Array<keyof typeof INVOICE_TYPES>).map((t) => <Chip key={t} on={form.c.invoiceType === t} onClick={() => set({ invoiceType: t })}>{INVOICE_TYPES[t]}</Chip>)}
          </Q>
          <Q n={5} title="ส่งบิลพร้อมสินค้ามาไหม" done={form.c.billWithGoods != null}>
            <Chip on={form.c.billWithGoods === "yes"} onClick={() => set({ billWithGoods: "yes" })}>ส่งมาพร้อมของ</Chip><Chip on={form.c.billWithGoods === "no"} onClick={() => set({ billWithGoods: "no" })}>ไม่ส่งมาพร้อมของ</Chip>
          </Q>
          <Q n={6} title="เอกสารออนไลน์ไหม" done={form.c.docsOnline != null}>
            <Chip on={form.c.docsOnline === "yes"} onClick={() => set({ docsOnline: "yes" })}>ออนไลน์</Chip><Chip on={form.c.docsOnline === "no"} onClick={() => set({ docsOnline: "no" })}>กระดาษ</Chip>
            {form.c.docsOnline === "yes" && <input className="input !w-48 !py-1 text-sm" maxLength={100} placeholder="ช่องทาง เช่น LINE / อีเมล" value={form.c.docsChannel} onChange={(e) => set({ docsChannel: e.target.value })} />}
          </Q>
          <Q n={7} title="ส่งวันไหนบ้าง (เลือกได้หลายวัน)" done={form.c.deliveryDays.length > 0}>
            {[1, 2, 3, 4, 5, 6, 0].map((d) => <Chip key={d} on={form.c.deliveryDays.includes(d)} onClick={() => set({ deliveryDays: toggle(form.c.deliveryDays, d).sort() })}>{DAY_NAMES[d].replace("วัน", "")}</Chip>)}
          </Q>
          <Q n={8} title="ถึงในกี่วัน (นับจากวันสั่ง)" done={form.c.leadDays != null}>
            {[0, 1, 2, 3, 5, 7].map((d) => <Chip key={d} on={form.c.leadDays === d} onClick={() => set({ leadDays: d })}>{d === 0 ? "วันเดียวกัน" : `${d} วัน`}</Chip>)}
            <input className="input !w-24 !py-1 text-sm" type="number" min={0} max={90} placeholder="อื่นๆ (วัน)" value={form.c.leadDays != null && ![0, 1, 2, 3, 5, 7].includes(form.c.leadDays) ? form.c.leadDays : ""}
              onChange={(e) => set({ leadDays: e.target.value === "" ? null : Math.max(0, Math.min(90, Math.round(Number(e.target.value)))) })} />
          </Q>

          <div className="flex gap-2 flex-wrap">
            <button type="button" className="btn-primary" disabled={busy || !form.name.trim()} onClick={() => void save()}>
              {busy ? "กำลังบันทึก…" : answered === CHECKLIST_QUESTIONS ? (canApprove ? "บันทึกและอนุมัติ" : "บันทึกและส่งอนุมัติ") : "บันทึกแบบร่าง"}
            </button>
            <button type="button" className="btn-secondary" disabled={busy} onClick={() => setForm(null)}>ยกเลิก</button>
          </div>
        </section>
      ) : (
        <button type="button" className="btn-primary" onClick={() => setForm(blank())}>+ ลงทะเบียนคู่ค้าใหม่</button>
      )}

      <div className="flex items-center gap-2 flex-wrap text-xs">
        <input className="input !w-64" value={q} placeholder="ค้นหาชื่อ / เลขผู้เสียภาษี" onChange={(e) => setQ(e.target.value)} />
        <button type="button" className={`chip ${filter === "all" ? "chip-active" : ""}`} onClick={() => setFilter("all")}>ทั้งหมด ({vendors.length})</button>
        <button type="button" className={`chip ${filter === "todo" ? "chip-active" : ""}`} onClick={() => setFilter("todo")}>ยังไม่ได้กรอกรายการตรวจสอบ ({counts.todo})</button>
        <button type="button" className={`chip ${filter === "pending" ? "chip-active" : ""}`} onClick={() => setFilter("pending")}>รออนุมัติ ({counts.pending})</button>
      </div>

      <div className="card p-0 divide-y divide-slate-50">
        {shown.length === 0 ? <div className="text-center py-8 text-slate-400 text-sm">{vendors.length === 0 ? "ยังไม่มี vendor" : "ไม่พบรายการ"}</div> : shown.map((v) => (
          <div key={v.id} className="px-3 py-2.5 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="font-medium text-slate-800 flex items-center gap-1.5 flex-wrap">
                {v.name}
                <span className={`text-[10px] font-normal rounded-full px-1.5 py-px ${v.status ? STATUS_CLS[v.status] : "bg-slate-100 text-slate-500"}`}>{v.status ? STATUS_LABEL[v.status] : "ยังไม่ได้ลงทะเบียน"}</span>
                {v.status && v.status !== "approved" && <span className="text-[10px] text-slate-400">{v.answered}/{CHECKLIST_QUESTIONS} ข้อ</span>}
              </div>
              <div className="text-[11px] text-slate-400">{v.taxId ? `เลขภาษี ${v.taxId}` : "ยังไม่มีเลขภาษี"}{v.category ? ` · ${v.category}` : ""}</div>
              {v.answered > 0 && <div className="text-xs text-slate-600 mt-0.5">{checklistSummary(v.checklist)}</div>}
              {v.status && <div className="text-[11px] text-slate-400 mt-0.5">กรอกโดย {v.regByName ?? "—"}{v.approvedAt ? ` · อนุมัติโดย ${v.approvedByName ?? "—"}` : ""}</div>}
            </div>
            <div className="flex items-center gap-3 shrink-0 text-xs">
              {canApprove && v.status === "pending" && <button type="button" className="text-emerald-700 font-semibold hover:underline" disabled={busy} onClick={async () => { if (await post({ approve: v.id })) setMsg({ ok: true, text: `อนุมัติ ${v.name} แล้ว` }); }}>อนุมัติ</button>}
              <button type="button" className="text-slate-500 hover:text-brand" disabled={busy} onClick={() => edit(v)}>{v.status ? "แก้รายการตรวจสอบ" : "กรอกรายการตรวจสอบ"}</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
