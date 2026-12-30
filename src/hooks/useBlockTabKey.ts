import { useEffect } from "react";

export function useBlockTabKey() {
  useEffect(() => {
    const blockTab = (e: KeyboardEvent) => {
      if (e.key === "Tab") {
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", blockTab, true);
    return () => window.removeEventListener("keydown", blockTab, true);
  }, []);
}
