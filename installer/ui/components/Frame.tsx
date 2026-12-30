// The window: drag region with the logo (left) and the language picker + close (right), an
// optional hero image behind the content, and the screen's content anchored to the bottom.
import type { ReactNode } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ArcFallGlyph } from "@app/components/brand/ArcFallLoader";
import heroTuruk from "@assets/brand/hero-turuk.webp";
import { LangPicker } from "./LangPicker";
import { t, type Lang } from "../i18n";
import { api } from "../api";

export type HeroMode = "full" | "dimmed" | "grayscale" | "none";

interface FrameProps {
  lang: Lang;
  onLang: (l: Lang) => void;
  hero?: HeroMode;
  /** Replaces the logo in the title bar (e.g. a back arrow and a title). */
  titleSlot?: ReactNode;
  /** False while an install, update or uninstall runs: closing would stop it halfway. */
  closable?: boolean;
  children: ReactNode;
}

const HERO_STYLE: Record<Exclude<HeroMode, "none">, string> = {
  full: "opacity-100",
  dimmed: "opacity-35",
  grayscale: "opacity-100 grayscale-[.85] brightness-[.55]",
};

export function Frame({ lang, onLang, hero = "full", titleSlot, closable = true, children }: FrameProps) {
  return (
    <div className="relative h-screen w-screen select-none overflow-hidden bg-[var(--bg-root)] text-gray-200">
      {hero === "none" ? (
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(500px_260px_at_50%_30%,rgb(var(--accent-rgb)/.13),transparent_70%)]" />
      ) : (
        <>
          {/* The letters stand 5.7 % of the picture's width left of its middle (measured on the stone's
              red); drawn 576 px wide here (720 × .8), so it steps 33 px right to stand mid-window. */}
          <img
            src={heroTuruk}
            alt=""
            draggable={false}
            className={`pointer-events-none absolute inset-0 h-full w-full object-contain object-[center_34%] translate-x-[33px] scale-[.8] transition-all duration-500 ${HERO_STYLE[hero]}`}
          />
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[rgb(var(--bg-deep-rgb)/.05)] from-25% to-[var(--bg-root)] to-70%" />
        </>
      )}
      <header data-tauri-drag-region className="relative z-10 flex h-10 items-center gap-3 px-4">
        <div data-tauri-drag-region className="flex flex-1 items-center gap-3">
          {titleSlot ?? <ArcFallGlyph size={22} label="ArcFall" className="text-white" />}
        </div>
        <LangPicker lang={lang} onChange={onLang} label={t(lang, "frame.lang")} />
        <button
          type="button"
          aria-label={t(lang, "frame.minimize")}
          title={t(lang, "frame.minimize")}
          onClick={() => void getCurrentWindow().minimize()}
          className="flex h-7 w-7 items-center justify-center rounded-md text-gray-500 hover:bg-white/5 hover:text-gray-200"
        >
          —
        </button>
        <button
          type="button"
          aria-label={t(lang, "frame.close")}
          title={t(lang, "frame.close")}
          disabled={!closable}
          onClick={() => void api.closeWindow().catch(() => {})}
          className="flex h-7 w-7 items-center justify-center rounded-md text-gray-500 hover:bg-[var(--err-fill)] hover:text-white disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-gray-500"
        >
          ✕
        </button>
      </header>
      <main className="absolute inset-x-0 bottom-0 top-10 z-10">{children}</main>
    </div>
  );
}
