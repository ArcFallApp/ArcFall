export type ModalKey = "config" | "path" | "profile" | "format" | "resolution" | "filterMenu";

export interface AppState {
  url: string;
  version: string;
  resolutionOpen: boolean;
  viewMode: "grid" | "list" | "cloud" | "terminal";
  previousUrl: string;
  confirmId: string | null;
  profileOpen: boolean;
  formatOpen: boolean;
  hoverProfile: string | null;
  menuProfile: string | null;
  filterText: string;
  configModalOpen: boolean;
  newProfileName: string;
  /** source: name shown in the dialog; sourceId: the profile it copies. */
  copyModal: { open: boolean; source: string; sourceId: string; name: string };
  copyHelpOpen: boolean;
  copyInputFocused: boolean;
  viewHover: string | null;
  pathModalOpen: boolean;
  pathInput: string;
  pathTouched: boolean;
  clipboardEnabled: boolean;
  pathExists: boolean;
  profileToasts: { id: number; name: string }[];
  newConfigFocused: boolean;
  filterMenuOpen: boolean;
  sortAscending: boolean;
  filterMenuNotify: boolean;
  showPathTooltip: boolean;
  resolutionListOpen: boolean;
  terminalSelectedId: string | null;
}

export type BooleanField = {
  [K in keyof AppState]: AppState[K] extends boolean ? K : never;
}[keyof AppState];

export type ModalField = Extract<
  keyof AppState,
  "configModalOpen" | "pathModalOpen" | "profileOpen" | "formatOpen" | "resolutionOpen" | "filterMenuOpen"
>;

export const modalFieldMap: Record<ModalKey, ModalField> = {
  config: "configModalOpen",
  path: "pathModalOpen",
  profile: "profileOpen",
  format: "formatOpen",
  resolution: "resolutionOpen",
  filterMenu: "filterMenuOpen"
};

export const defaultCopyModal: AppState["copyModal"] = { open: false, source: "", sourceId: "", name: "" };

export const createInitialState = (): AppState => ({
  url: "",
  version: "",
  resolutionOpen: false,
  viewMode: "grid",
  previousUrl: "",
  confirmId: null,
  profileOpen: false,
  formatOpen: false,
  hoverProfile: null,
  menuProfile: null,
  filterText: "",
  configModalOpen: false,
  newProfileName: "my-new-config-name",
  copyModal: { ...defaultCopyModal },
  copyHelpOpen: false,
  copyInputFocused: false,
  viewHover: null,
  pathModalOpen: false,
  pathInput: "",
  pathTouched: false,
  clipboardEnabled: false,
  pathExists: true,
  profileToasts: [],
  newConfigFocused: false,
  filterMenuOpen: false,
  sortAscending: true,
  filterMenuNotify: true,
  showPathTooltip: false,
  resolutionListOpen: false,
  terminalSelectedId: null
});
