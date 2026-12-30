// Every installer string, in Turkish and English. The default language comes from Rust
// (the Windows UI language); the picker in the top-right switches it.

export type Lang = "tr" | "en";

const tr = {
  "frame.close": "Kapat",
  "frame.minimize": "Küçült",
  "frame.lang": "Dil",
  "common.version": "Sürüm {v}",
  "common.loading": "Hazırlanıyor…",

  "welcome.install": "Kur",
  "welcome.upgrade": "Güncelle",
  "welcome.repair": "Onar",
  "welcome.downgrade": "Eski sürüme dön",
  "welcome.components": "Gerekli bileşenleri de indir (~{mb} MB)",
  "welcome.options": "Seçenekler",
  "welcome.uninstall": "Kaldır",
  "welcome.downgradeWarning": "Kurulu sürüm daha yeni ({v}). Eski sürüme dönülsün mü?",

  "running.withDownloads":
    "ArcFall şu an açık ve {n} indirme sürüyor. Başlayınca ArcFall kapatılacak, süren indirmeler kesilecek.",
  "running.withOneDownload":
    "ArcFall şu an açık ve {n} indirme sürüyor. Başlayınca ArcFall kapatılacak, süren indirmeler kesilecek.",
  "running.idle": "ArcFall şu an açık. Başlayınca kapatılacak.",

  "options.title": "Seçenekler",
  "options.dir": "Kurulum yeri",
  "options.browse": "Gözat",
  "options.dirLocked": "Kurulu bir ArcFall var; yerini değiştirmek için önce kaldır.",
  "options.desktop": "Masaüstüne kısayol",
  "options.startMenu": "Başlat menüsüne ekle",
  "options.autostart": "Windows açılışında başlat",
  "options.componentsTitle": "Bileşenler",
  "options.present": "sistemde var",
  "options.gpl": "ArcFall özgür yazılımdır (GPL-3.0-or-later).",
  "options.allVersions": "Tüm sürümler",
  "options.back": "Geri",

  "installing.title": "Kuruluyor…",
  "installing.cancel": "İptal",
  "installing.cancelling": "Durduruluyor…",
  "state.waiting": "bekliyor",
  "state.downloading": "iniyor",
  "state.installing": "kuruluyor",
  "state.verifying": "doğrulanıyor",
  "state.done": "tamam",
  "state.skipped": "atlandı",
  "state.error": "hata",
  "installing.componentError": "Hata — ArcFall açılınca yeniden sorulacak",

  "done.title": "ArcFall hazır",
  "done.launch": "Başlat",
  "done.close": "Kapat",
  "done.componentsFailed": "Bazı bileşenler kurulamadı; ArcFall açılınca yeniden sorulacak.",
  "done.failedTitle": "Kurulum tamamlanamadı",
  "done.failedBody": "Yapılan değişiklikler geri alındı.",
  "done.openLog": "Günlüğü aç",

  "updating.title": "ArcFall güncelleniyor",

  "uninstall.title": "ArcFall'u kaldır",
  "uninstall.body": "Uygulama silinecek. Bunları da silmek ister misin?",
  "uninstall.settings": "Ayarlar, profiller ve geçmiş",
  "uninstall.components": "İndirilen bileşenler (yt-dlp, ffmpeg, Deno)",
  "uninstall.confirm": "Kaldır",
  "uninstall.cancel": "Vazgeç",
  "uninstall.working": "Kaldırılıyor…",
  "uninstall.doneTitle": "ArcFall kaldırıldı",
  "uninstall.failedTitle": "Kaldırma tamamlanamadı",
} as const;

export type Key = keyof typeof tr;

const en: Record<Key, string> = {
  "frame.close": "Close",
  "frame.minimize": "Minimize",
  "frame.lang": "Language",
  "common.version": "Version {v}",
  "common.loading": "Getting ready…",

  "welcome.install": "Install",
  "welcome.upgrade": "Update",
  "welcome.repair": "Repair",
  "welcome.downgrade": "Downgrade",
  "welcome.components": "Also download required components (~{mb} MB)",
  "welcome.options": "Options",
  "welcome.uninstall": "Uninstall",
  "welcome.downgradeWarning": "A newer version is installed ({v}). Go back to the older version?",

  "running.withDownloads":
    "ArcFall is open with {n} downloads running. ArcFall will be closed when you start, and running downloads will be stopped.",
  "running.withOneDownload":
    "ArcFall is open with {n} download running. ArcFall will be closed when you start, and the running download will be stopped.",
  "running.idle": "ArcFall is open. It will be closed when you start.",

  "options.title": "Options",
  "options.dir": "Install location",
  "options.browse": "Browse",
  "options.dirLocked": "ArcFall is already installed; uninstall it first to change its location.",
  "options.desktop": "Desktop shortcut",
  "options.startMenu": "Add to Start menu",
  "options.autostart": "Start with Windows",
  "options.componentsTitle": "Components",
  "options.present": "already installed",
  "options.gpl": "ArcFall is free software (GPL-3.0-or-later).",
  "options.allVersions": "All versions",
  "options.back": "Back",

  "installing.title": "Installing…",
  "installing.cancel": "Cancel",
  "installing.cancelling": "Stopping…",
  "state.waiting": "waiting",
  "state.downloading": "downloading",
  "state.installing": "installing",
  "state.verifying": "verifying",
  "state.done": "done",
  "state.skipped": "skipped",
  "state.error": "error",
  "installing.componentError": "Failed — ArcFall will ask again on start",

  "done.title": "ArcFall is ready",
  "done.launch": "Launch",
  "done.close": "Close",
  "done.componentsFailed": "Some components could not be installed; ArcFall will ask again on start.",
  "done.failedTitle": "Installation could not finish",
  "done.failedBody": "The changes were rolled back.",
  "done.openLog": "Open log",

  "updating.title": "Updating ArcFall",

  "uninstall.title": "Uninstall ArcFall",
  "uninstall.body": "The app will be removed. Remove these too?",
  "uninstall.settings": "Settings, profiles and history",
  "uninstall.components": "Downloaded components (yt-dlp, ffmpeg, Deno)",
  "uninstall.confirm": "Uninstall",
  "uninstall.cancel": "Cancel",
  "uninstall.working": "Uninstalling…",
  "uninstall.doneTitle": "ArcFall was removed",
  "uninstall.failedTitle": "Uninstall could not finish",
};

export const dict: Record<Lang, Record<Key, string>> = { tr, en };

export function t(lang: Lang, key: Key, vars?: Record<string, string | number>): string {
  let text = dict[lang][key];
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.split(`{${name}}`).join(String(value));
    }
  }
  return text;
}
