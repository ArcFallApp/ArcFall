import { RefObject, useEffect } from "react";
import { AppAction } from "../state/appActions";
import { AppState } from "../state/appState";

type SetField = <K extends keyof AppState>(field: K, value: AppState[K]) => void;

interface OutsideRefs {
  profileRef: RefObject<HTMLDivElement>;
  pathRef: RefObject<HTMLDivElement>;
  filterMenuRef: RefObject<HTMLDivElement>;
  formatRef: RefObject<HTMLDivElement>;
  resolutionRef: RefObject<HTMLDivElement>;
}

export function useOutsideClose(
  refs: OutsideRefs,
  dispatch: (action: AppAction) => void,
  setField: SetField
) {
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      const target = e.target as Node;

      if (refs.profileRef.current && !refs.profileRef.current.contains(target)) {
        dispatch({ type: "modal/close", modal: "profile" });
        setField("menuProfile", null);
        setField("filterText", "");
      }
      if (refs.pathRef.current && !refs.pathRef.current.contains(target)) {
        dispatch({ type: "modal/close", modal: "path" });
      }
      if (refs.filterMenuRef.current && !refs.filterMenuRef.current.contains(target)) {
        dispatch({ type: "modal/close", modal: "filterMenu" });
      }
      if (refs.formatRef.current && !refs.formatRef.current.contains(target)) {
        dispatch({ type: "modal/close", modal: "format" });
      }
      if (refs.resolutionRef.current && !refs.resolutionRef.current.contains(target)) {
        dispatch({ type: "modal/close", modal: "resolution" });
        setField("resolutionListOpen", false);
      }
    };

    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [dispatch, refs.filterMenuRef, refs.formatRef, refs.pathRef, refs.profileRef, refs.resolutionRef, setField]);
}
