import { useEffect } from "react";
import { AppAction } from "../state/appActions";

export function useEscapeClose(dispatch: (action: AppAction) => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        dispatch({ type: "modal/close", modal: "config" });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dispatch]);
}
