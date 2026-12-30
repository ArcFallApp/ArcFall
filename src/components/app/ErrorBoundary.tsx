import React from "react";
import { reportError } from "../../lib/errorHandler";
import { tStatic } from "../../lib/i18nStatic";

type Props = {
  children: React.ReactNode;
  onError?: (error: Error, info: React.ErrorInfo) => void;
};

type State = {
  hasError: boolean;
  message: string;
};

export class ErrorBoundary extends React.Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, message: "" };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error?.message || tStatic("errorBoundary.error.1") };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    this.props.onError?.(error, info);
    reportError(error, { source: "boundary", info });
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="h-screen w-screen bg-[var(--bg-deep)] text-white flex flex-col items-center justify-center gap-4">
          <div className="text-lg font-semibold">{tStatic("errorBoundary.title")}</div>
          <div className="text-xs text-gray-300 max-w-xl text-center break-words px-4">
            {this.state.message || tStatic("errorBoundary.unknown")}
          </div>
          <button
            onClick={() => (window.location.href = window.location.href)}
            className="px-4 py-2 rounded-md bg-[var(--accent)] text-[var(--text-inverse)] font-semibold"
          >
            {tStatic("errorBoundary.reload")}
          </button>
          <div className="text-lg font-bold underline underline-offset-4 text-[var(--accent)] flex text-center items-center justify-center m-5">ArcFall</div>
        </div>
      );
    }

    return this.props.children;
  }
}
