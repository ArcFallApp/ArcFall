import { useEffect, useState } from "react";
import { Code } from "lucide-react";
import { useI18n } from "../../hooks/useI18n";
import { alwaysWritten, exampleFileName, extensionOf, folderLevelsUsed, MAX_FOLDER_LEVELS, type NamingSettings } from "../../features/fileName/exampleName";
import { ipc } from "../../lib/ipc";
import type { Section } from "../../lib/ipc/types";
import { TemplateBox } from "./TemplateBox";
import { SectionBubble } from "./SectionBubble";
import { CustomTemplateBox } from "./CustomTemplateBox";
import { PresetMenu } from "./PresetMenu";

// The file-name editor of the settings window (File name row) and of the folder window: the box,
// a pill's bubble, the `</>` view of the template Rust builds, and the live example. It only
// reports the new list; Rust stores and checks it. In Expert mode the `</>` view is a text box
// for a hand-written template; while one is saved it names the files and the pills rest.

/** The folder separator the example shows. */
const pathSep = (): "\\" | "/" => (typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent) ? "\\" : "/");

export function FileNameEditor({
  settings,
  profileId,
  onChange,
  title,
  expert = false
}: {
  settings: NamingSettings;
  /** The profile whose stored template the `</>` view reads. */
  profileId: string;
  onChange: (patch: { fileName: Section[]; customTemplate?: null } | { customTemplate: string | null }) => void;
  /** Shown left of the `</>` button (the folder window); the settings row has its own. */
  title?: string;
  /** Expert level: the `</>` view can be edited by hand. */
  expert?: boolean;
}) {
  const { t } = useI18n();
  // The open bubble: its index and what stood there, so a list changed under it (Rust's checks,
  // another profile) does not leave it on another section. A separator keeps it open across presets.
  const [opened, setOpened] = useState<{ index: number; key: string } | null>(null);
  const [raw, setRaw] = useState(false);
  // The template read for one profile and list (null text: it could not be read).
  const [template, setTemplate] = useState<{ key: string; text: string | null } | null>(null);
  const [customExample, setCustomExample] = useState<string | null>(null);
  // The text box holds a text Rust refused: no example name stands for it.
  const [boxInvalid, setBoxInvalid] = useState(false);
  const custom = settings.customTemplate ?? null;
  const sections = settings.fileName;
  // Rust's template is the saved hand-written one while it exists: read again when it comes or goes.
  const sectionsKey = `${custom !== null}\n${JSON.stringify(sections)}`;
  // Bumped by Back to pills, so the text box starts again from the pills' template.
  const [cleared, setCleared] = useState(0);
  const keyOf = (s: Section | undefined) => (!s ? "" : s.kind !== "field" ? "sep" : `field:${s.field}`);
  const openIndex = opened && keyOf(sections[opened.index]) === opened.key ? opened.index : null;
  const setOpenIndex = (i: number | null) => setOpened(i === null ? null : { index: i, key: keyOf(sections[i]) });

  useEffect(() => setOpened(null), [profileId]);
  // Forget a bubble whose section went away, so the same field added there later opens closed.
  useEffect(() => {
    if (opened && openIndex === null) setOpened(null);
  }, [opened, openIndex]);

  // Read again whenever the stored list changes (the settings come back from Rust after a save).
  useEffect(() => {
    if (!raw) return;
    let live = true;
    const key = `${profileId}\n${sectionsKey}`;
    ipc
      .profileOutputTemplate({ id: profileId })
      .then(text => live && setTemplate({ key, text }))
      .catch(() => live && setTemplate({ key, text: null }));
    return () => {
      live = false;
    };
  }, [raw, profileId, sectionsKey]);

  const change = (next: Section[]) => onChange({ fileName: next });
  const folderLevelsFull = folderLevelsUsed(sections) >= MAX_FOLDER_LEVELS;
  const templateText = template?.key !== `${profileId}\n${sectionsKey}` ? null : template.text;
  const editing = expert && raw;
  // The hand-written box: editable in Expert's `</>` view (from the pills' template when nothing
  // is saved yet), read-only while a saved one rests the pills.
  const boxValue = custom ?? (editing && templateText !== null ? templateText.replace(/\.%\(ext\)s$/, "") : null);
  const showBox = boxValue !== null && (editing || custom !== null);
  const sep = pathSep();
  const invalidShown = showBox && boxInvalid;

  return (
    <div data-testid="file-name-editor" className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        {title ? <div className="text-sm font-semibold text-gray-100">{title}</div> : <span />}
        <div className="flex items-center gap-1">
          <PresetMenu
            key={profileId}
            settings={settings}
            sep={sep}
            onPick={patch => {
              setOpenIndex(null);
              if (patch.customTemplate === null) setCleared(n => n + 1);
              onChange(patch);
            }}
          />
          <button
            type="button"
            aria-label={t("fileName.raw")}
            aria-pressed={raw}
            title={t("fileName.raw")}
            onClick={() => {
              setOpenIndex(null);
              setRaw(v => !v);
            }}
            className={`h-6 w-7 rounded-[4px] flex items-center justify-center transition-colors ${
              raw ? "bg-[var(--accent-fill)] text-white" : "text-gray-400 hover:text-white hover:bg-white/5"
            }`}
          >
            <Code size={14} />
          </button>
        </div>
      </div>
      {showBox ? (
        <CustomTemplateBox
          key={`${profileId}\n${editing}\n${cleared}`}
          value={boxValue}
          editable={editing}
          note={editing ? undefined : t(expert ? "fileName.customInUse" : "fileName.customExpertOnly")}
          onSave={text => onChange({ customTemplate: text })}
          onBackToPills={
            custom !== null
              ? () => {
                  setCleared(n => n + 1);
                  onChange({ customTemplate: null });
                }
              : undefined
          }
          onExample={setCustomExample}
          onInvalid={setBoxInvalid}
        />
      ) : raw ? (
        <div
          data-testid="file-name-raw"
          className="min-h-[36px] px-2 py-1.5 rounded-[4px] border border-[var(--line-strong)] bg-[var(--bg-field)] font-mono text-[12px] text-gray-200 break-all select-text"
        >
          {template?.key !== `${profileId}\n${sectionsKey}` ? "" : (template.text ?? t("fileName.rawError"))}
        </div>
      ) : (
        <TemplateBox
          sections={sections}
          onChange={change}
          openIndex={openIndex}
          onOpen={setOpenIndex}
          bubble={i => (
            <SectionBubble
              section={sections[i]}
              folderLevelsFull={folderLevelsFull}
              boundTo={(() => {
                const next = sections[i + 1];
                return next?.kind === "field" ? { field: next.field, always: alwaysWritten(next.field, next.mods) } : null;
              })()}
              onChange={s => change(sections.map((old, j) => (j === i ? s : old)))}
              onCheck={s => ipc.fileNameCheck({ fileName: sections.map((old, j) => (j === i ? s : old)) }).catch(() => null)}
              onClose={() => setOpenIndex(null)}
            />
          )}
        />
      )}
      <div className="flex items-start justify-between gap-3">
        <div data-testid="file-name-example" className="text-[12.5px] text-gray-300 break-all">
          {invalidShown ? (
            <>
              <span className="text-gray-400">{t("fileName.exampleApprox")}</span> <span className="text-gray-500">—</span>
            </>
          ) : custom !== null ? (
            <>
              <span className="text-gray-400">{t("fileName.exampleApprox")}</span>{" "}
              <span className="text-[var(--accent)]">
                {customExample === null ? "" : `${customExample.split("/").join(sep)}.${extensionOf(settings)}`}
              </span>
            </>
          ) : (
            <>
              <span className="text-gray-400">{t("fileName.example")}</span>{" "}
              <span className="text-[var(--accent)]">{exampleFileName(settings, sep)}</span>
            </>
          )}
        </div>
        <span className="shrink-0 font-mono text-[10.5px] text-gray-500">--OUTPUT</span>
      </div>
    </div>
  );
}
