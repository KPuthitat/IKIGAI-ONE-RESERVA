// "Matched with the bank statement" mark on an ACCOUNTA payment / income row (owner 2027-01-02): the reconciliation page matched this row to a statement line.
export default function StatementBadge({ date }: { date?: string | null }) {
  if (!date) return null;
  const [y, m, d] = date.split("-").map(Number);
  return <span className="pill pill-emerald whitespace-nowrap" title={`จับคู่กับรายการใน statement ธนาคารแล้ว (วันที่ ${d}/${m}/${y + 543})`}>✓ ตรง statement</span>;
}
