# Bileşen kurulumu (yt-dlp, Deno, ffmpeg) / Component setup

## Türkçe

ArcFall üç dış araçla çalışır. Açılışta üçünü de arar; eksik ya da eski olanı sana sorup resmi GitHub sürümünden indirir,
doğrular ve `%APPDATA%\.arcfall\bin` klasörüne kurar (Araçlar → **Bileşenler**). Otomatik kurulum olmazsa (internet yok,
doğrulama tutmadı, "Şimdi değil" dedin) aşağıdaki adımlarla elle kurabilirsin.

| Araç | Ne için | Resmi indirme sayfası | İndirilecek dosya |
|---|---|---|---|
| yt-dlp | Videoları indirir; olmadan hiçbir indirme başlamaz | https://github.com/yt-dlp/yt-dlp/releases/latest | `yt-dlp.exe` |
| Deno | yt-dlp'nin YouTube'daki JavaScript sınamalarını çözmesi için; sürüm **2.3 veya üstü** olmalı | https://github.com/denoland/deno/releases/latest | `deno-x86_64-pc-windows-msvc.zip` (içinden `deno.exe`) |
| ffmpeg | Görüntü ile sesi birleştirmek (yüksek kalite) ve mp3'e dönüştürmek için | https://github.com/yt-dlp/FFmpeg-Builds/releases/latest | `ffmpeg-master-latest-win64-gpl.zip` (içindeki `bin` klasöründen `ffmpeg.exe` ve `ffprobe.exe`) |

### Exe nereye konur

İki yerden biri:

- **PATH'teki herhangi bir klasör** (ya da exe'nin bulunduğu klasörü PATH'e ekle). Böylece araç komut satırından da çalışır.
- **`%APPDATA%\.arcfall\bin`** (klasör yoksa oluştur). ArcFall önce bu klasöre, sonra PATH'e bakar. Bu klasördeki araçlar
  alt çubuktaki ipucunda "(uygulama)" olarak görünür ve ArcFall kaldırılınca silinir.

Sonra ArcFall'ı yeniden başlat: araçlar açılışta aranır.

### Nasıl kontrol edilir

Yeni bir komut satırı açıp (PATH değişikliği yeni pencerede geçerli olur) şunları çalıştır:

```
yt-dlp --version
deno --version
ffmpeg -version
```

- `yt-dlp --version` bir tarih yazar (ör. `2026.12.06`). 60 günden eskiyse ArcFall "yt-dlp eski" uyarısı verir; YouTube'da
  eski sürüm sık hata verir.
- `deno --version` ilk satırda `deno 2.3.0` ya da daha yeni bir sürüm yazmalı.
- `ffmpeg -version` `ffmpeg version ...` satırıyla başlar.

`%APPDATA%\.arcfall\bin` içine koyduysan komutları o klasörde çalıştır (ör. `"%APPDATA%\.arcfall\bin\deno.exe" --version`).
Uygulamada: alt çubukta `✓ yt-dlp <sürüm>` görünür; üzerine gelince üç aracın sürümü ve nereden bulunduğu (uygulama / sistem) yazar.

## English

ArcFall relies on three external tools. At start-up it looks for all three; when one is missing or outdated it asks you,
then downloads it from the official GitHub release, verifies it and installs it into `%APPDATA%\.arcfall\bin`
(Tools → **Components**). If the automatic install is not possible (no internet, verification failed, you chose "Not now"),
install the tools by hand as described below.

| Tool | What it is for | Official download page | File to download |
|---|---|---|---|
| yt-dlp | Downloads the videos; without it no download starts | https://github.com/yt-dlp/yt-dlp/releases/latest | `yt-dlp.exe` |
| Deno | Lets yt-dlp solve YouTube's JavaScript challenges; must be version **2.3 or newer** | https://github.com/denoland/deno/releases/latest | `deno-x86_64-pc-windows-msvc.zip` (take `deno.exe` from it) |
| ffmpeg | Merges video and audio (high quality) and converts to mp3 | https://github.com/yt-dlp/FFmpeg-Builds/releases/latest | `ffmpeg-master-latest-win64-gpl.zip` (`ffmpeg.exe` and `ffprobe.exe` from its `bin` folder) |

### Where to put the exe

Either:

- **any folder on PATH** (or add the exe's folder to PATH). The tool then also works from the command line.
- **`%APPDATA%\.arcfall\bin`** (create the folder if it does not exist). ArcFall looks there first, then on PATH. Tools in
  this folder show as "(app)" in the footer tooltip and are removed when ArcFall is uninstalled.

Then restart ArcFall: the tools are looked up at start-up.

### How to check

Open a new command prompt (PATH changes apply to new windows) and run:

```
yt-dlp --version
deno --version
ffmpeg -version
```

- `yt-dlp --version` prints a date (e.g. `2026.12.06`). If it is more than 60 days old ArcFall shows "yt-dlp outdated";
  old versions often fail on YouTube.
- `deno --version` must print `deno 2.3.0` or newer on its first line.
- `ffmpeg -version` starts with a `ffmpeg version ...` line.

If you used `%APPDATA%\.arcfall\bin`, run the commands from that folder (e.g. `"%APPDATA%\.arcfall\bin\deno.exe" --version`).
In the app the footer shows `✓ yt-dlp <version>`; hovering it lists all three tools with their version and where each was
found (app / system).
