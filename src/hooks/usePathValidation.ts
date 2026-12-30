import { useEffect, useRef } from "react";
import { ipc } from "../lib/ipc";

export function usePathValidation(
  pathInput: string,
  pathModalOpen: boolean,
  setExists: (exists: boolean) => void,
  touchPath: () => void
) {
  // setExists referansı her render'da değişse bile efekt yeniden tetiklenmesin diye ref'te tutuyoruz
  const setExistsRef = useRef(setExists);
  useEffect(() => {
    setExistsRef.current = setExists;
  }, [setExists]);

  // Modal açıldığında 1 kere path touched işaretle
  useEffect(() => {
    if (pathModalOpen) {
      touchPath();
    }
  }, [pathModalOpen]); // ❗ touchPath dependency’den çıkarıldı

  // Path değiştiğinde veya modal açıldığında pathExists kontrolü yap
  useEffect(() => {
    let cancelled = false;

    const verify = async () => {
      if (!pathModalOpen) return;
      if (!pathInput) {
        if (!cancelled) setExistsRef.current(false);
        return;
      }

      try {
        const exists = await ipc.pathExists({ path: pathInput });
        if (!cancelled) {
          setExistsRef.current(Boolean(exists));
        }
      } catch {
        if (!cancelled) setExistsRef.current(false);
      }
    };

    verify();

    return () => {
      cancelled = true;
    };
  }, [pathInput, pathModalOpen]);
}
