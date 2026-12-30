import { AppState, BooleanField, ModalKey } from "./appState";

export type ModalAction =
  | { type: "modal/open"; modal: ModalKey }
  | { type: "modal/close"; modal: ModalKey };

export type SetFieldAction<K extends keyof AppState = keyof AppState> = {
  type: "input/setField";
  field: K;
  value: AppState[K];
};

export type InputAction =
  | { [K in keyof AppState]: SetFieldAction<K> }[keyof AppState]
  | { type: "input/toggle"; field: BooleanField };

export type UrlHistoryAction =
  | { type: "input/url/setWithHistory"; url: string }
  | { type: "input/url/restorePrevious" };

export type CopyModalAction =
  | { type: "modal/copy/update"; payload: Partial<AppState["copyModal"]> }
  | { type: "modal/copy/reset" };

export type ToastAction =
  | { type: "toast/add"; toast: { id: number; name: string } }
  | { type: "toast/remove"; id: number };

export type AppAction =
  | ModalAction
  | InputAction
  | UrlHistoryAction
  | CopyModalAction
  | ToastAction
