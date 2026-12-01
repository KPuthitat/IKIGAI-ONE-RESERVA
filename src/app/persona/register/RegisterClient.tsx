"use client";

import { useRouter } from "next/navigation";
import PortalSelfRegister from "../portal/PortalSelfRegister";

export default function RegisterClient() {
  const router = useRouter();
  return (
    <>
      <p className="text-xs text-emerald-700 bg-emerald-50 rounded-lg py-1.5">✓ ยืนยัน LINE แล้ว</p>
      <PortalSelfRegister onDone={() => router.replace("/staff")} />
    </>
  );
}
