"use client";

import { useEffect } from "react";
import { NEEDS_FIX as needs, toAsciiNumber as conv } from "@/lib/thai-digits";

// Number fields keep working while a Thai keyboard is active (owner 2026-12-12). A page cannot switch a computer's keyboard language, so instead the
// characters a Thai (Kedmanee) layout produces on the number keys are turned into their numeric meaning as they are typed: ๐-๙ → 0-9, ใ → "." and ม → ",".
// It only touches fields meant for numbers: type=number, or inputmode numeric / decimal / tel. Pasted text is converted the same way.
function isNumeric(el: EventTarget | null): el is HTMLInputElement {
  if (!(el instanceof HTMLInputElement)) return false;
  const m = (el.getAttribute("inputmode") ?? "").toLowerCase();
  return el.type === "number" || m === "numeric" || m === "decimal" || m === "tel";
}

export default function NumericKeyFix() {
  useEffect(() => {
    const onBefore = (e: Event) => {
      const ie = e as InputEvent;
      if (!isNumeric(e.target) || typeof ie.data !== "string" || !needs.test(ie.data)) return;
      e.preventDefault();
      document.execCommand("insertText", false, conv(ie.data));
    };
    const onPaste = (e: ClipboardEvent) => {
      const t = e.clipboardData?.getData("text") ?? "";
      if (!isNumeric(e.target) || !needs.test(t)) return;
      e.preventDefault();
      document.execCommand("insertText", false, conv(t));
    };
    document.addEventListener("beforeinput", onBefore, true);
    document.addEventListener("paste", onPaste, true);
    return () => { document.removeEventListener("beforeinput", onBefore, true); document.removeEventListener("paste", onPaste, true); };
  }, []);
  return null;
}
