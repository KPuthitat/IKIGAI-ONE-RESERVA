// In-app admin / staff paths only (used by /go): no other host, no protocol-relative, backslash or .. tricks.
export function safeInternalPath(p: string | null): string | null {
  if (!p || !/^\/(admin|staff)\/[A-Za-z0-9/_\-.]*(\?[A-Za-z0-9_=&%\-.:]*)?$/.test(p) || p.includes("//") || p.includes("..")) return null;
  return p;
}

