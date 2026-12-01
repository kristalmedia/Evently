"use client";

import { useEffect } from "react";

/** Opens the print dialog once the page has loaded and its client
 *  components have rendered (used by `?print=1` links). */
export function AutoPrint() {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const go = () => {
      timer = setTimeout(() => window.print(), 600);
    };
    if (document.readyState === "complete") go();
    else window.addEventListener("load", go, { once: true });
    return () => {
      clearTimeout(timer);
      window.removeEventListener("load", go);
    };
  }, []);
  return null;
}
