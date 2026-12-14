"use client";

import { useEffect } from "react";
import { NEEDS_FIX as needs, toAsciiNumber as conv, numericKeyFor } from "@/lib/thai-digits";

// Number fields keep working while a Thai keyboard is active (owner 2026-12-12). A page cannot switch a computer's keyboard language, so instead the
// characters a Thai (Kedmanee) layout produces on the number keys are turned into their numeric meaning as they are typed: ๐-๙ → 0-9, ใ → "." and ม → ",".
// Digit keys are also read by their physical key (numericKeyFor), so even the unshifted number row of a Thai layout gives 0-9.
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
    // Whatever keyboard language is on, the digit keys type digits in a number field: decided by the physical key, so a Thai layout's ๅ / ภ ถ … never reach the box.
    const onKey = (e: KeyboardEvent) => {
      const el = e.target;
      if (!isNumeric(el) || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      const m = (el.getAttribute("inputmode") ?? "").toLowerCase();
      const ch = numericKeyFor(e.code, e.key, e.shiftKey, { decimal: m === "decimal" || el.type === "number", signed: el.type === "number" });
      if (ch == null) return;
      e.preventDefault();
      document.execCommand("insertText", false, ch);
    };
    const onPaste = (e: ClipboardEvent) => {
      const t = e.clipboardData?.getData("text") ?? "";
      if (!isNumeric(e.target) || !needs.test(t)) return;
      e.preventDefault();
      document.execCommand("insertText", false, conv(t));
    };
    document.addEventListener("beforeinput", onBefore, true);
    document.addEventListener("paste", onPaste, true);
    document.addEventListener("keydown", onKey, true);
    return () => { document.removeEventListener("keydown", onKey, true); document.removeEventListener("beforeinput", onBefore, true); document.removeEventListener("paste", onPaste, true); };
  }, []);
  return null;
}
