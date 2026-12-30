// Loads the context from Rust and routes between the screens.
import { useEffect, useRef, useState } from "react";
import { api, type Context, type FinishedEvent } from "./api";
import { initialChoices, type Choices } from "./choices";
import { Frame, type HeroMode } from "./components/Frame";
import { t, type Lang } from "./i18n";
import { Done } from "./screens/Done";
import { Installing, type Rows } from "./screens/Installing";
import { Options, OptionsTitle } from "./screens/Options";
import { Uninstall } from "./screens/Uninstall";
import { Updating } from "./screens/Updating";
import { Welcome } from "./screens/Welcome";

type Screen = "welcome" | "options" | "installing" | "done" | "uninstall";

export function App() {
  const [ctx, setCtx] = useState<Context | null>(null);
  const [lang, setLang] = useState<Lang>("tr");
  const [error, setError] = useState<string | null>(null);
  const [screen, setScreen] = useState<Screen>("welcome");
  const [choices, setChoices] = useState<Choices | null>(null);
  const [rows, setRows] = useState<Rows>({});
  const [cancelling, setCancelling] = useState(false);
  const [result, setResult] = useState<FinishedEvent | null>(null);
  // The uninstall and update screens report while their work runs (the window must not close).
  const [busy, setBusy] = useState(false);
  const offs = useRef<(() => void)[]>([]);

  useEffect(() => {
    api
      .getContext()
      .then((c) => {
        setCtx(c);
        setLang(c.lang);
        setChoices(initialChoices(c));
      })
      .catch((e) => setError(String(e)));
    return () => offs.current.forEach((off) => off());
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  if (!ctx || !choices) {
    return (
      <Frame lang={lang} onLang={setLang} hero="none">
        <div className="flex h-full items-center justify-center text-sm text-gray-500">
          {error ?? t(lang, "common.loading")}
        </div>
      </Frame>
    );
  }

  if (ctx.mode === "uninstall") {
    return (
      <Frame lang={lang} onLang={setLang} hero="grayscale" closable={!busy}>
        <Uninstall lang={lang} onBusy={setBusy} />
      </Frame>
    );
  }
  if (ctx.mode === "update") {
    return (
      <Frame lang={lang} onLang={setLang} hero="none" closable={!busy}>
        <Updating lang={lang} ctx={ctx} onBusy={setBusy} />
      </Frame>
    );
  }

  const finish = (e: FinishedEvent) => {
    setResult(e);
    setScreen("done");
  };

  const start = async () => {
    setRows({ app: { state: "downloading" } });
    setCancelling(false);
    setScreen("installing");
    try {
      // Listen first, so no early event is lost.
      offs.current.push(
        await api.onStep((e) =>
          setRows((r) => ({ ...r, [e.part]: { state: e.state, received: e.received, total: e.total } })),
        ),
        await api.onFinished(finish),
      );
      await api.startInstall({
        dir: choices.dir,
        desktop: choices.desktop,
        start_menu: choices.startMenu,
        autostart: choices.autostart,
        lang,
        components: choices.components,
      });
    } catch (e) {
      finish({ ok: false, components: [], error: String(e) });
    }
  };

  const cancel = () => {
    setCancelling(true);
    void api.cancel();
  };

  if (screen === "uninstall") {
    return (
      <Frame lang={lang} onLang={setLang} hero="grayscale" closable={!busy}>
        <Uninstall lang={lang} onBusy={setBusy} onCancel={() => setScreen("welcome")} />
      </Frame>
    );
  }

  const hero: HeroMode = screen === "options" ? "none" : screen === "installing" ? "dimmed" : "full";
  return (
    <Frame
      lang={lang}
      onLang={setLang}
      hero={hero}
      closable={screen !== "installing"}
      titleSlot={screen === "options" ? <OptionsTitle lang={lang} onBack={() => setScreen("welcome")} /> : undefined}
    >
      {screen === "welcome" && (
        <Welcome
          lang={lang}
          ctx={ctx}
          choices={choices}
          onChoices={setChoices}
          onOptions={() => setScreen("options")}
          onStart={() => void start()}
          onUninstall={() => setScreen("uninstall")}
        />
      )}
      {screen === "options" && (
        <Options
          lang={lang}
          ctx={ctx}
          choices={choices}
          onChoices={setChoices}
          onBack={() => setScreen("welcome")}
          onStart={() => void start()}
        />
      )}
      {screen === "installing" && (
        <Installing
          lang={lang}
          components={choices.components}
          rows={rows}
          cancelling={cancelling}
          onCancel={cancel}
        />
      )}
      {screen === "done" && result && <Done lang={lang} result={result} />}
    </Frame>
  );
}
