import { useEffect, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ChevronDown, Download, Home, PackageCheck, ShieldCheck, Sparkles, Star, Wrench, X, Zap } from "lucide-react";
import { useI18n } from "../../hooks/useI18n";
import { useWhatsNewStore } from "../../features/whatsNew/useWhatsNewStore";
import { PROJECT_LINKS } from "../../config/projectLinks";
import { splitHighlights, type HighlightIcon, type LocalizedNotes, type ReleaseNotes } from "../../features/whatsNew/whatsNewModel";

export const ICONS: Record<HighlightIcon, typeof Zap> = {
  bolt: Zap,
  download: Download,
  "package-check": PackageCheck,
  home: Home,
  star: Star,
  shield: ShieldCheck,
  sparkles: Sparkles,
  wrench: Wrench
};

// Card icon colours, in order; the icon box uses the same colour at 14%.
export const CARD_COLOURS = ["var(--deco-1)", "var(--deco-2)", "var(--deco-3)", "var(--deco-4)"];

function Fold({ title, aside, children }: { title: string; aside: (open: boolean) => string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-t border-[var(--line)]">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(o => !o)}
        className="w-full flex items-center justify-between py-3 text-left text-[14px] font-semibold text-gray-200 hover:text-white"
      >
        <span>{title}</span>
        <span className="flex items-center gap-1 text-[12px] font-normal text-gray-400">
          {aside(open)}
          <ChevronDown size={16} className={`transition-transform ${open ? "rotate-180" : ""}`} />
        </span>
      </button>
      {open && <div className="pb-3">{children}</div>}
    </div>
  );
}

function Bullets({ items }: { items: string[] }) {
  return (
    <ul className="space-y-1.5 text-[13px] text-gray-300 list-disc pl-5 marker:text-[var(--accent-text)]">
      {items.map((item, i) => (
        <li key={i}>{item}</li>
      ))}
    </ul>
  );
}

export function WhatsNewModal() {
  const open = useWhatsNewStore(s => s.open);
  const shown = useWhatsNewStore(s => s.shown);
  const close = useWhatsNewStore(s => s.close);
  const { t, rich, lang } = useI18n();
  const reduceMotion = useReducedMotion();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, close]);

  const latest = shown[0];
  const older = shown.slice(1);
  const pick = (n: ReleaseNotes): LocalizedNotes => (lang === "turkish" ? n.tr : n.en);
  const formatDate = (date: string) =>
    new Intl.DateTimeFormat(lang === "turkish" ? "tr-TR" : "en-US", { day: "numeric", month: "long", year: "numeric" }).format(
      new Date(date + "T00:00:00")
    );
  const countAside = (count: number) => (isOpen: boolean) =>
    isOpen ? t("whatsNew.hide") : rich("whatsNew.count", { values: { count } });

  return (
    <AnimatePresence>
      {open && latest && (
        <motion.div
          key="whats-new"
          initial={reduceMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={reduceMotion ? undefined : { opacity: 0 }}
          className="fixed inset-0 z-[9999] bg-black/60 flex items-center justify-center px-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="whats-new-title"
        >
          <motion.div
            initial={reduceMotion ? false : { opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2 }}
            className="w-full max-w-[600px] max-h-[85vh] flex flex-col bg-[var(--bg-card)] border border-[var(--line)] rounded-xl shadow-[0_18px_40px_rgba(0,0,0,0.45)] overflow-hidden"
            // The glow belongs to the whole window, not the header band, so it fades out softly over the
            // cards instead of stopping at the band's edge.
            style={{
              backgroundImage:
                "radial-gradient(620px 360px at 0% 0%, rgb(var(--accent-rgb)/0.16), rgb(var(--accent-rgb)/0.06) 45%, transparent 100%)"
            }}
          >
            <WhatsNewHeader
              kicker={rich("whatsNew.kicker", { values: { version: latest.version, date: formatDate(latest.date) } })}
              notes={pick(latest)}
              closeLabel={t("whatsNew.close")}
              onClose={close}
            />

            <div className="flex-1 overflow-y-auto px-6 pb-2">
              <LatestBody notes={pick(latest)} t={t} countAside={countAside} />
              {older.length > 0 && (
                <Fold title={t("whatsNew.older")} aside={countAside(older.length)}>
                  <div className="space-y-4">
                    {older.map(n => {
                      const notes = pick(n);
                      return (
                        <div key={n.version}>
                          <div className="text-[13px] font-semibold text-white">
                            {notes.title}{" "}
                            <span className="font-normal text-gray-400">
                              · {n.version} · {formatDate(n.date)}
                            </span>
                          </div>
                          <div className="mt-1.5">
                            <Bullets items={[...notes.highlights.map(h => `${h.title}: ${h.text}`), ...notes.fixes]} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </Fold>
              )}
            </div>

            <div className="flex items-center justify-between gap-4 px-6 py-4 border-t border-[var(--line)]">
              <a
                href={PROJECT_LINKS.releases}
                target="_blank"
                rel="noreferrer"
                className="text-[13px] font-semibold text-[var(--accent-text)] hover:underline"
              >
                {t("whatsNew.allReleases")}
              </a>
              <button
                type="button"
                onClick={close}
                className="min-h-[44px] px-5 rounded-md bg-[var(--accent-fill)] text-white text-[14px] font-semibold hover:brightness-110"
              >
                {t("whatsNew.done")}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function WhatsNewHeader({
  kicker,
  notes,
  closeLabel,
  onClose
}: {
  kicker: string;
  notes: LocalizedNotes;
  closeLabel: string;
  onClose: () => void;
}) {
  return (
    <div className="relative px-6 pt-6 pb-4">
      <button
        type="button"
        aria-label={closeLabel}
        onClick={onClose}
        className="absolute top-3 right-3 p-2 rounded-md text-gray-400 hover:text-white hover:bg-white/5"
      >
        <X size={18} />
      </button>
      <div className="text-[12px] uppercase tracking-wide text-[var(--accent-text)] font-semibold pr-10">{kicker}</div>
      <h2 id="whats-new-title" className="mt-2 text-[24px] font-bold text-white leading-tight pr-10">
        {notes.title}
      </h2>
      <p className="mt-2 text-[14px] text-gray-300 leading-relaxed">{notes.intro}</p>
    </div>
  );
}

function LatestBody({
  notes,
  t,
  countAside
}: {
  notes: LocalizedNotes;
  t: (key: string) => string;
  countAside: (count: number) => (open: boolean) => string;
}) {
  const { cards, more } = splitHighlights(notes.highlights);
  return (
    <>
      <div className="space-y-3 pb-4">
        {cards.map((h, i) => {
          const Icon = ICONS[h.icon];
          const colour = CARD_COLOURS[i % CARD_COLOURS.length];
          return (
            <div key={i} className="flex gap-3 rounded-lg bg-white/[0.03] border border-[var(--line)] p-3">
              <div
                className="w-10 h-10 shrink-0 rounded-lg flex items-center justify-center"
                style={{ backgroundColor: `color-mix(in srgb, ${colour} 14%, transparent)`, color: colour }}
              >
                <Icon size={20} />
              </div>
              <div>
                <div className="text-[14px] font-semibold text-white">{h.title}</div>
                <div className="mt-0.5 text-[13px] text-gray-300 leading-relaxed">{h.text}</div>
              </div>
            </div>
          );
        })}
      </div>
      {more.length > 0 && (
        <Fold title={t("whatsNew.more")} aside={countAside(more.length)}>
          <Bullets items={more.map(h => `${h.title}: ${h.text}`)} />
        </Fold>
      )}
      {notes.fixes.length > 0 && (
        <Fold title={t("whatsNew.fixes")} aside={countAside(notes.fixes.length)}>
          <Bullets items={notes.fixes} />
        </Fold>
      )}
    </>
  );
}
