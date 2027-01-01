"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { SweepPosition, SweepRule, SweepTransfer } from "@/lib/account-sweep";

const baht = (n: number) => n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const ROLE: Record<string, string> = { collection: "บัญชีรับเงินขายรายวัน", main: "บัญชีหลัก", loan: "บัญชีสินเชื่อ (ตัดชำระเท่านั้น)" };

export default function SweepClient({ accounts, rules, positions, transfers }: { accounts: Array<{ id: number; name: string }>; rules: SweepRule[]; positions: SweepPosition[]; transfers: SweepTransfer[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [f, setF] = useState({ accountId: "", role: "collection", floor: "10000", tolerance: "500", target: "" });
  const [copied, setCopied] = useState("");
  async function issue(accountId: number, direction: "sweep" | "refill", amount: number) {
    setBusy(true); setErr("");
    const r = await fetch("/api/admin/accounta/sweep/code", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "issue", accountId, direction, amount }) });
    setBusy(false);
    if (!r.ok) { setErr(((await r.json().catch(() => ({}))) as { message?: string }).message ?? "ออกรหัสไม่สำเร็จ"); return; }
    router.refresh();
  }
  async function voidCode(id: number) {
    setBusy(true);
    await fetch("/api/admin/accounta/sweep/code", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "void", id }) });
    setBusy(false); router.refresh();
  }
  const copy = (code: string) => { void navigator.clipboard?.writeText(code); setCopied(code); };
  const nameOf = (id: number | null) => accounts.find((a) => a.id === id)?.name ?? "-";
  async function post(body: object, done?: () => void) {
    setBusy(true); setErr("");
    const r = await fetch("/api/admin/accounta/sweep", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    setBusy(false);
    if (!r.ok) { setErr(((await r.json().catch(() => ({}))) as { message?: string }).message ?? "บันทึกไม่สำเร็จ"); return; }
    done?.(); router.refresh();
  }
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-bold text-slate-800">ตัดยอดรายวัน</h1>
        <p className="text-sm text-slate-500">บัญชีรับเงินขายเก็บเงินสดย่อยไว้ตามยอดที่ตั้ง ทุกวันตัดส่วนที่เกินไปบัญชีหลัก หรือเติมส่วนที่ขาดจากบัญชีหลัก เมื่อส่วนต่างเกินช่วงยอมรับ การย้ายเงินระหว่างบัญชีเป็นกระแสเงินสด ไม่ใช่รายรับหรือรายจ่าย ระบบอ่านยอดจากสเตทเมนต์ล่าสุดที่นำเข้า</p>
      </div>
      {err && <div className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{err}</div>}

      {positions.length === 0 && <div className="card text-sm text-slate-500">ยังไม่ได้ตั้งบัญชีรับเงินขายรายวัน ตั้งค่าด้านล่าง</div>}
      {positions.map((p) => (
        <div key={p.rule.accountId} className="card space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-bold text-slate-800">{p.accountName}</h2>
            <span className="text-xs text-slate-500">ยอดล่าสุด {p.balance == null ? "-" : `฿${baht(p.balance)}`}{p.asOf ? ` ณ ${p.asOf}` : ""}</span>
          </div>
          {p.action === "sweep" && <div className="rounded-xl bg-amber-50 p-3 text-sm">ควรตัดไป <b>{p.targetName}</b> จำนวน <b>฿{baht(p.amount)}</b> เพื่อให้เหลือ ฿{baht(p.rule.floor)}</div>}
          {p.action === "refill" && <div className="rounded-xl bg-red-50 p-3 text-sm">ควรเติมจาก <b>{p.targetName}</b> จำนวน <b>฿{baht(p.amount)}</b> เพื่อให้กลับเป็น ฿{baht(p.rule.floor)}</div>}
          {(p.action === "sweep" || p.action === "refill") && (
            <button type="button" className="btn-primary" disabled={busy} onClick={() => issue(p.rule.accountId, p.action as "sweep" | "refill", p.amount)}>ออกรหัสโอน ฿{baht(p.amount)}</button>
          )}
          {p.action === "ok" && <div className="rounded-xl bg-emerald-50 p-3 text-sm">ยอดอยู่ในช่วงยอมรับ (±฿{baht(p.rule.tolerance)}) ไม่ต้องตัดยอด</div>}
          {p.warnings.map((w) => <div key={w} className="text-sm text-amber-700">{w}</div>)}
          {p.unexplained.length > 0 && (
            <ul className="space-y-1 border-t border-slate-100 pt-2 text-xs text-slate-600">
              {p.unexplained.map((u) => <li key={u.id}>{u.date} · ฿{baht(u.amount)} · {u.description || "-"}</li>)}
            </ul>
          )}
        </div>
      ))}

      {transfers.length > 0 && (
        <div className="card space-y-2">
          <h2 className="font-bold text-slate-800 text-sm">รหัสโอนตัดยอด</h2>
          <p className="text-xs text-slate-500">คัดลอกรหัสไปใส่ในช่องบันทึกการโอนของแอปธนาคาร เมื่อนำเข้าสเตทเมนต์ ระบบจับคู่ทั้งฝั่งโอนออกและฝั่งรับเข้าให้เอง</p>
          {transfers.map((t) => (
            <div key={t.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 p-3 text-sm">
              <div>
                <div><b className="font-mono text-brand">{t.code}</b> · ฿{baht(t.amount)}</div>
                <div className="text-xs text-slate-500">{t.fromName} → {t.toName} · {t.status === "void" ? "ยกเลิก" : t.status === "done" ? `จับคู่สเตทเมนต์แล้ว (ฝั่งรับ ${t.matchedIn ? "พบแล้ว" : "รอสเตทเมนต์"})` : "ยังไม่พบในสเตทเมนต์"}</div>
              </div>
              {t.status === "issued" && (
                <div className="flex gap-2">
                  <button type="button" className="btn-secondary" onClick={() => copy(t.code)}>{copied === t.code ? "คัดลอกแล้ว" : "คัดลอกรหัส"}</button>
                  <button type="button" className="btn-sm" disabled={busy} onClick={() => voidCode(t.id)}>ยกเลิกรหัส</button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="card space-y-3">
        <h2 className="font-bold text-slate-800 text-sm">ตั้งบทบาทบัญชีธนาคาร</h2>
        {rules.length > 0 && (
          <ul className="space-y-1 text-sm">
            {rules.map((r) => (
              <li key={r.accountId} className="flex flex-wrap items-center justify-between gap-2">
                <span>{nameOf(r.accountId)} · {ROLE[r.role]}{r.role === "collection" ? ` · เหลือ ฿${baht(r.floor)} ±฿${baht(r.tolerance)} → ${nameOf(r.targetAccountId)}` : ""}</span>
                <button type="button" className="btn-sm" disabled={busy} onClick={() => post({ accountId: r.accountId, clear: true })}>ลบ</button>
              </li>
            ))}
          </ul>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs text-slate-600">บัญชี<select className="input mt-1 w-full" value={f.accountId} onChange={(e) => setF({ ...f, accountId: e.target.value })}><option value="">เลือกบัญชี</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
          <label className="text-xs text-slate-600">บทบาท<select className="input mt-1 w-full" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{Object.entries(ROLE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          {f.role === "collection" && (<>
            <label className="text-xs text-slate-600">ยอดที่ต้องเหลือไว้เป็นเงินสดย่อย (บาท)<input className="input mt-1 w-full" inputMode="decimal" value={f.floor} onChange={(e) => setF({ ...f, floor: e.target.value })} /></label>
            <label className="text-xs text-slate-600">ช่วงยอมรับ (บาท)<input className="input mt-1 w-full" inputMode="decimal" value={f.tolerance} onChange={(e) => setF({ ...f, tolerance: e.target.value })} /></label>
            <label className="text-xs text-slate-600 sm:col-span-2">ตัดยอดไปบัญชี<select className="input mt-1 w-full" value={f.target} onChange={(e) => setF({ ...f, target: e.target.value })}><option value="">เลือกบัญชีปลายทาง</option>{accounts.filter((a) => String(a.id) !== f.accountId).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
          </>)}
        </div>
        <button type="button" className="btn-primary" disabled={busy || !f.accountId || (f.role === "collection" && !f.target)}
          onClick={() => post({ accountId: Number(f.accountId), role: f.role, floor: Number(f.floor) || 0, tolerance: Number(f.tolerance) || 0, targetAccountId: f.role === "collection" ? Number(f.target) : null })}>บันทึก</button>
      </div>
    </div>
  );
}
