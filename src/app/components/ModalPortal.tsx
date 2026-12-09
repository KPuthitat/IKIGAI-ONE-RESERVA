"use client";

import { createPortal } from "react-dom";

// Renders a dialog on <body> so no sticky header or transformed ancestor can clip it (owner 2026-12-09: the form opened under the top bar).
export default function ModalPortal({ children }: { children: React.ReactNode }) {
  if (typeof document === "undefined") return null;
  return createPortal(children, document.body);
}
