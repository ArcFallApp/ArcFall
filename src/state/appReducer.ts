import { AppAction, ModalAction } from "./appActions";
import { AppState, ModalKey, modalFieldMap, defaultCopyModal } from "./appState";

export function appReducer(state: AppState, action: AppAction): AppState {
  switch (action.type) {
    case "input/setField":
      return { ...state, [action.field]: action.value };
    case "input/toggle":
      return { ...state, [action.field]: !state[action.field] } as AppState;
    case "modal/open":
      return handleModal(state, action, true);
    case "modal/close":
      return handleModal(state, action, false);
    case "input/url/setWithHistory":
      return { ...state, previousUrl: state.url, url: action.url };
    case "input/url/restorePrevious":
      if (!state.previousUrl) return state;
      return { ...state, url: state.previousUrl, previousUrl: state.url };
    case "modal/copy/update":
      return { ...state, copyModal: { ...state.copyModal, ...action.payload } };
    case "modal/copy/reset":
      return { ...state, copyModal: { ...defaultCopyModal }, copyHelpOpen: false, copyInputFocused: false };
    case "toast/add":
      return { ...state, profileToasts: [...state.profileToasts, action.toast] };
    case "toast/remove":
      return { ...state, profileToasts: state.profileToasts.filter(t => t.id !== action.id) };

    default: {
      const _exhaustive: never = action;
      return state;
    }
  }
}

const handleModal = (state: AppState, action: ModalAction, open: boolean) => {
  const field = modalFieldMap[action.modal as ModalKey];
  return { ...state, [field]: open } as AppState;
};
