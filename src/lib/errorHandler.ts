type ErrorSource =
  | "renderer"
  | "promise"
  | "boundary"
  | "manual"
  | "ipc"
  | "whatsNew";

type ErrorContext = {
  source?: ErrorSource;
  info?: any;
};

const MAX_MESSAGE_LENGTH = 500;

type GlobalErrorEvent =
  | {
      type: "error";
      message: string;
    }
  | {
      type: "unhandledrejection";
      message: string;
    };

type GlobalErrorSubscriber = (event: GlobalErrorEvent) => void;

const globalErrorSubscribers = new Set<GlobalErrorSubscriber>();
let globalErrorHandlingInitialized = false;
let globalErrorHandlingRefCount = 0;

export const formatErrorMessage = (err: unknown, fallback = "Unexpected error"): string => {
  if (!err) return fallback;
  if (typeof err === "string") return err.slice(0, MAX_MESSAGE_LENGTH);
  if (err instanceof Error) return (err.message || fallback).slice(0, MAX_MESSAGE_LENGTH);
  if (typeof err === "object") {
    try {
      return JSON.stringify(err).slice(0, MAX_MESSAGE_LENGTH);
    } catch {
      /* ignore */
    }
  }
  return String(err).slice(0, MAX_MESSAGE_LENGTH);
};

export const reportError = (
  err: unknown,
  ctx: ErrorContext = {},
  notify?: (message: string) => void
): string => {
  const message = formatErrorMessage(err);
  // eslint-disable-next-line no-console
  console.error("[AppError]", ctx?.source || "unknown", ctx?.info || "", err);
  if (notify) notify(message);
  return message;
};

const notifyGlobalErrorSubscribers = (event: GlobalErrorEvent) => {
  for (const subscriber of globalErrorSubscribers) {
    try {
      subscriber(event);
    } catch (err) {
      reportError(err, { source: "manual", info: "global-error-subscriber" });
    }
  }
};

const onGlobalWindowError = (event: ErrorEvent) => {
  reportError(event.error || event.message, { source: "renderer", info: event.filename });
  notifyGlobalErrorSubscribers({ type: "error", message: event.message || "" });
};

const onGlobalWindowRejection = (event: PromiseRejectionEvent) => {
  reportError(event.reason, { source: "promise" });
  const message = (event.reason && event.reason.message) || String(event.reason || "Promise rejection");
  notifyGlobalErrorSubscribers({ type: "unhandledrejection", message });
};

const attachGlobalErrorHandlers = () => {
  if (typeof window === "undefined" || globalErrorHandlingInitialized) return;
  window.addEventListener("error", onGlobalWindowError);
  window.addEventListener("unhandledrejection", onGlobalWindowRejection);
  globalErrorHandlingInitialized = true;
};

const detachGlobalErrorHandlers = () => {
  if (typeof window === "undefined" || !globalErrorHandlingInitialized) return;
  window.removeEventListener("error", onGlobalWindowError);
  window.removeEventListener("unhandledrejection", onGlobalWindowRejection);
  globalErrorHandlingInitialized = false;
};

export const initializeGlobalErrorHandling = () => {
  if (typeof window === "undefined") {
    return () => undefined;
  }

  globalErrorHandlingRefCount += 1;
  attachGlobalErrorHandlers();

  let cleanedUp = false;
  return () => {
    if (cleanedUp) return;
    cleanedUp = true;
    globalErrorHandlingRefCount = Math.max(0, globalErrorHandlingRefCount - 1);
    if (globalErrorHandlingRefCount === 0) {
      detachGlobalErrorHandlers();
    }
  };
};

export const subscribeToGlobalErrors = (subscriber: GlobalErrorSubscriber) => {
  globalErrorSubscribers.add(subscriber);
  return () => {
    globalErrorSubscribers.delete(subscriber);
  };
};
