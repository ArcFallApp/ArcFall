import type { AppState } from "../../state/appState";

type SetField = <K extends keyof AppState>(field: K, value: AppState[K]) => void;

type UsePathTemplateParams = {
  setField: SetField;
  /** Opens the folder dialog and stores the pick in the active profile; the stored folder, or null. */
  chooseOutputDir: () => Promise<string | null>;
  pathExists: (payload: { path: string }) => Promise<boolean>;
};

export const usePathTemplate = ({
  setField,
  chooseOutputDir,
  pathExists
}: UsePathTemplateParams) => {
  const handleSelectDir = async () => {
    const dir = await chooseOutputDir();
    if (!dir) return;
    setField("pathInput", dir);
    setField("pathTouched", true);
    try {
      const exists = await pathExists({ path: dir });
      setField("pathExists", Boolean(exists));
    } catch {
      setField("pathExists", false);
    }
  };

  return {
    handleSelectDir
  };
};
