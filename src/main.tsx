import { installTauriBridge } from "./lib/tauriBridge";
installTauriBridge();

import React, { useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { LogWindow } from "./LogWindow";
// Self-hosted (OFL) instead of the Google Fonts @import: no request to Google on every start,
// works offline, and the CSP no longer allows a remote font host.
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "@fontsource/roboto/300.css";
import "@fontsource/roboto/400.css";
import "@fontsource/alex-brush/400.css";
import "./index.css";
import { ErrorBoundary } from "./components/app/ErrorBoundary";

type Route =
  | { kind: "app" }
  | { kind: "ipc-debug" }
  | { kind: "log"; id: string };

const normalizeRoutePath = (value: string): string => {
  const withoutHash = value.replace(/^#/, "").trim();
  if (!withoutHash) return "/";
  if (withoutHash.length > 1 && withoutHash.endsWith("/")) {
    return withoutHash.slice(0, -1);
  }
  return withoutHash;
};

const isIpcDebugRoute = (): boolean => {
  if (!import.meta.env.DEV) return false;
  const hashPath = normalizeRoutePath(window.location.hash);
  const pathname = normalizeRoutePath(window.location.pathname);
  return hashPath === "/__ipc-debug" || pathname === "/__ipc-debug";
};

const DevIpcDebugPanel = import.meta.env.DEV
  ? React.lazy(async () => {
      const mod = await import("./debug/IpcDebugPanel");
      return { default: mod.IpcDebugPanel };
    })
  : null;

const getRoute = (): Route => {
  if (isIpcDebugRoute()) {
    return { kind: "ipc-debug" };
  }

  const match = window.location.hash.match(/^#\/log\/(.+)/i);
  if (match?.[1]) {
    let id = match[1];
    try {
      id = decodeURIComponent(match[1]);
    } catch {
      // Malformed percent-encoding in the hash; fall back to the raw value
      // rather than letting URIError propagate (this can be reached outside
      // React's render path, where an ErrorBoundary won't catch it).
    }
    return { kind: "log", id };
  }
  return { kind: "app" };
};

function Root() {
  const [route, setRoute] = useState<Route>(getRoute());

  useEffect(() => {
    const handler = () => setRoute(getRoute());
    window.addEventListener("hashchange", handler);
    window.addEventListener("popstate", handler);
    return () => {
      window.removeEventListener("hashchange", handler);
      window.removeEventListener("popstate", handler);
    };
  }, []);

  if (route.kind === "ipc-debug" && DevIpcDebugPanel) {
    return (
      <React.Suspense fallback={null}>
        <DevIpcDebugPanel />
      </React.Suspense>
    );
  }

  if (route.kind === "log") {
    return <LogWindow downloadId={route.id} />;
  }

  return <App />;
}

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element #root not found in index.html");
}

// The handwritten Alex Brush face is only used by views that are not on screen at startup (e.g. the
// "coming soon" view), so the browser would fetch and decode it on the first click there: a
// measured ~67 ms frame that also froze the snowfall. Load it once the app is idle instead.
const preloadHandwriteFont = () => {
  document.fonts?.load('1em "Alex Brush"').catch(() => {});
};
if ("requestIdleCallback" in window) {
  window.requestIdleCallback(preloadHandwriteFont, { timeout: 3000 });
} else {
  setTimeout(preloadHandwriteFont, 1500);
}

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <Root />
    </ErrorBoundary>
  </React.StrictMode>
);
