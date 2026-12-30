<div align="center">

<img src="docs/media/banner-en.png" alt="ArcFall: a calm, simple Windows downloader built on yt-dlp" width="800">

<br>

Paste a link, pick a quality, done. A friendly face for [yt-dlp](https://github.com/yt-dlp/yt-dlp).

<br>

[![Release](https://img.shields.io/github/v/release/ArcFallApp/ArcFall?style=flat-square&color=2b7fd6&label=release)](https://github.com/ArcFallApp/ArcFall/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/ArcFallApp/ArcFall/total?style=flat-square&color=2b7fd6)](https://github.com/ArcFallApp/ArcFall/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/ArcFallApp/ArcFall/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/ArcFallApp/ArcFall/actions/workflows/ci.yml)
[![License: GPL v3](https://img.shields.io/badge/license-GPL--3.0-2b7fd6?style=flat-square)](LICENSE)
[![Windows 10/11](https://img.shields.io/badge/Windows-10%20%7C%2011-2b7fd6?style=flat-square)](#install)

<a href="https://github.com/ArcFallApp/ArcFall/releases/latest"><img src="https://img.shields.io/badge/Download_for_Windows-2b7fd6?style=for-the-badge" alt="Download for Windows" height="40"></a>

**English** · [Türkçe](README.tr.md)

<br>

<img src="docs/media/paste-and-download.gif" alt="Paste a link and ArcFall downloads it" width="800">

</div>

<br>

<table>
<tr>
<td align="center" width="33%">🛡️<br><b>No account, no ads, no tracking</b><br><sub>ArcFall collects nothing about you or what you download.</sub></td>
<td align="center" width="33%">✅<br><b>Tools from the source</b><br><sub>yt-dlp, Deno and ffmpeg come from their official releases and are verified.</sub></td>
<td align="center" width="33%">🪶<br><b>Light and native</b><br><sub>Built with Tauri and Rust; no bundled browser.</sub></td>
</tr>
</table>

## Why ArcFall?

yt-dlp is very powerful, but it lives on the command line. ArcFall puts that power in a window, no commands to
remember:

- **No setup chores.** It finds yt-dlp, ffmpeg and Deno; if one is missing, it downloads it from the official source and
  verifies it.
- **See what you get before you download.** Look at the formats and sizes a link really offers, and take only the
  parts you want.
- **Works while you're away.** Leave downloads for the night, follow channels, and let the computer sleep or shut down
  when everything is done.

## Features

<table>
<tr>
<td width="45%">

### Ask for format

See the formats a link really offers (video + audio, video only, audio only) and pick one before it downloads: for the next download only, or every time.

</td>
<td><img src="docs/media/ask-format.gif" alt="Pick a format before downloading"></td>
</tr>
<tr>
<td><img src="docs/media/choose-parts.gif" alt="Pick chapters and time ranges"></td>
<td width="45%">

### Choose parts

Download only the chapters or time ranges you want, each saved as its own file.

</td>
</tr>
<tr>
<td width="45%">

### Start schedule

Start downloads once at a set time, or every day within the hours you pick (e.g. 01:00–07:00). When the range ends, what is still running pauses.

</td>
<td><img src="docs/media/start-timer.gif" alt="Leave downloads for the night hours"></td>
</tr>
</table>

**And also**

- 🎚️ **Quality presets:** video or audio-only (mp3) downloads, with presets for quality
- 📺 **Play on any TV:** H.264 + AAC in MP4, a format every TV can open
- 📡 **Channel follow:** new videos from channels you follow download by themselves, with the channel's own profile
- ⏯️ **Full control:** pause, resume and cancel downloads, with a log for every download
- 📋 **Clipboard pickup:** copied links are caught automatically (optional)
- 🔄 **Updates in the app:** ArcFall tells you about a new version, checks it and installs it
- 🧰 **Component setup:** yt-dlp, Deno and ffmpeg are downloaded from their official releases and verified
- 🌐 **Turkish and English** interface, and it minimizes to the system tray

## Install

1. Download `ArcFall-Setup-<version>.exe` from the [latest release](https://github.com/ArcFallApp/ArcFall/releases/latest).
2. Run it. On first launch ArcFall offers to set up the tools it needs (yt-dlp, Deno, ffmpeg).

Prefer to set the tools up yourself? See [docs/bilesen-kurulumu.md](docs/bilesen-kurulumu.md).

<details>
<summary><b>Building from source</b></summary>

<br>

Requirements: Windows 10/11, [Node.js](https://nodejs.org/) 20.19+ or 22.12+,
[Rust](https://www.rust-lang.org/tools/install) 1.77.2+ and
[Tauri's Windows prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
npm ci
npm run dev              # run in development mode
npm run build            # build the installer (target/release/setup/ArcFall-Setup-<version>.exe)
npm run dev:setup        # run the installer in development mode
npm test                 # frontend tests (app + installer)
cargo test --workspace   # Rust tests
```

</details>

## Known issues

- **Windows 10/11 only.** There is no macOS or Linux version yet.
- **The installer is not code-signed**, so Windows shows a warning the first time you run it. The FAQ says what to do.
- **In 1.0.0 the GitHub links inside the app do not open** (**Idea or Bug?**, **Help → Project Page**, the release notes
  link in the update window). Fixed in the next release.
- **Uninstalling leaves an empty `arcfall-uninstall-…` folder in `%TEMP%`.** Harmless; fixed in the next release.

Found something else, or have an idea? [Open an issue](https://github.com/ArcFallApp/ArcFall/issues/new/choose).

## FAQ

<details>
<summary><b>Which sites does it work with?</b></summary>
<br>

Every site yt-dlp supports: see its <a href="https://github.com/yt-dlp/yt-dlp/blob/master/supportedsites.md">list of supported sites</a>.
When your yt-dlp gets old, ArcFall offers to update it.

</details>

<details>
<summary><b>Windows says "Windows protected your PC". Is it safe?</b></summary>
<br>

The installer is not code-signed yet, so SmartScreen warns about it. Click <b>More info → Run anyway</b>.
Each release also carries a <code>.sha256</code> file you can check the installer against.

</details>

<details>
<summary><b>How do updates arrive?</b></summary>
<br>

When a new version is out, ArcFall shows it at startup; you can also check from <b>Help → Check for updates</b>.
The update is verified before it is installed, and your downloads and settings stay as they are.

</details>

<details>
<summary><b>Where are the tools kept?</b></summary>
<br>

In <code>%APPDATA%\.arcfall\bin</code>. They are removed when you uninstall ArcFall. Tools you installed yourself on
PATH work too.

</details>

## License

ArcFall is distributed under the [GNU GPL v3.0 or later](LICENSE).

yt-dlp, Deno and ffmpeg are not part of ArcFall. They are downloaded onto your computer from their own official
releases and are covered by their own licenses.

<br>

<div align="center">
<sub>Made by <a href="https://github.com/mergenworks">mergenworks</a></sub>
</div>
