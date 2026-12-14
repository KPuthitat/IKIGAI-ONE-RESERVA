"use client";

import { useEffect } from "react";

/** Shows the health report once LINE Seed Sans TH has loaded, so the text never jumps from the fallback font to the brand font.
 *  The CSS (.hr-wait) shows it anyway after 1.2 s, so a slow font or a failed script never leaves the page empty. */
export default function HealthFontsReady() {
  useEffect(() => {
    const done = () => document.documentElement.classList.add("hr-ready");
    if (!("fonts" in document)) { done(); return; }
    document.fonts.ready.then(done, done);
  }, []);
  return null;
}
