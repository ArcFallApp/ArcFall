<div align="center">

<img src="docs/media/banner-tr.png" alt="ArcFall: yt-dlp üzerine kurulu, sade ve sakin bir Windows indirme uygulaması" width="800">

<br>

Bağlantıyı yapıştır, kaliteyi seç, gerisini ArcFall halletsin. [yt-dlp](https://github.com/yt-dlp/yt-dlp)'nin güler yüzü.

<br>

[![Sürüm](https://img.shields.io/github/v/release/ArcFallApp/ArcFall?style=flat-square&color=2b7fd6&label=s%C3%BCr%C3%BCm)](https://github.com/ArcFallApp/ArcFall/releases/latest)
[![İndirme](https://img.shields.io/github/downloads/ArcFallApp/ArcFall/total?style=flat-square&color=2b7fd6&label=indirme)](https://github.com/ArcFallApp/ArcFall/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/ArcFallApp/ArcFall/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/ArcFallApp/ArcFall/actions/workflows/ci.yml)
[![Lisans: GPL v3](https://img.shields.io/badge/lisans-GPL--3.0-2b7fd6?style=flat-square)](LICENSE)
[![Windows 10/11](https://img.shields.io/badge/Windows-10%20%7C%2011-2b7fd6?style=flat-square)](#kurulum)

<a href="https://github.com/ArcFallApp/ArcFall/releases/latest"><img src="https://img.shields.io/badge/Windows_i%C3%A7in_indir-2b7fd6?style=for-the-badge" alt="Windows için indir" height="40"></a>

[English](README.md) · **Türkçe**

<br>

<img src="docs/media/paste-and-download.gif" alt="Bağlantı yapıştır, ArcFall indirsin" width="800">

</div>

<br>

<table>
<tr>
<td align="center" width="33%">🛡️<br><b>Hesap yok, reklam yok, izleme yok</b><br><sub>ArcFall ne senin ne de indirdiklerin hakkında bilgi toplar.</sub></td>
<td align="center" width="33%">✅<br><b>Araçlar kaynağından</b><br><sub>yt-dlp, Deno ve ffmpeg resmi sürümlerinden iner ve doğrulanır.</sub></td>
<td align="center" width="33%">🪶<br><b>Hafif ve yerel</b><br><sub>Tauri ve Rust ile yazıldı; içinde ayrı bir tarayıcı taşımaz.</sub></td>
</tr>
</table>

## Neden ArcFall?

yt-dlp çok güçlü ama komut satırında çalışır. ArcFall bu gücü, komut ezberlemeden kullanabileceğin bir pencereye taşır:

- **Kurulumla uğraştırmaz.** yt-dlp, ffmpeg ve Deno'yu kendisi bulur; eksikse resmi kaynağından indirip doğrular.
- **Ne indireceğini önceden görürsün.** Bağlantının sunduğu biçimleri ve boyutları indirmeden önce görür, yalnız
  istediğin bölümleri alırsın.
- **Sen başında değilken de çalışır.** İndirmeleri gece saatlerine bırak, kanalları takip et; işler bitince bilgisayar
  uyusun ya da kapansın.

## Özellikler

<table>
<tr>
<td width="45%">

### Format sor

Bağlantının gerçekte sunduğu biçimleri (görüntü + ses, yalnız görüntü, yalnız ses) gör ve indirmeden önce birini seç: yalnız sıradaki indirme için ya da her seferinde.

</td>
<td><img src="docs/media/ask-format.gif" alt="İndirmeden önce biçim seçme"></td>
</tr>
<tr>
<td><img src="docs/media/choose-parts.gif" alt="Bölümleri ve zaman aralıklarını seçme"></td>
<td width="45%">

### Parça seç

Videonun yalnız istediğin bölümlerini ya da zaman aralıklarını indir; her biri ayrı dosya olarak kaydedilir.

</td>
</tr>
<tr>
<td width="45%">

### Başlangıç zamanlayıcısı

İndirmeleri bir kez belli bir saatte ya da her gün seçtiğin saat aralığında başlat (ör. gece 01:00–07:00). Aralık bitince süren indirmeler duraklar.

</td>
<td><img src="docs/media/start-timer.gif" alt="İndirmeleri gece saatlerine bırakma"></td>
</tr>
</table>

**Ve dahası**

- 🎚️ **Kalite ön ayarları:** video ya da yalnız ses (mp3) indirme, kalite ön ayarlarıyla
- 📺 **TV'de oynasın:** her TV'nin açabildiği biçim (H.264 + AAC, MP4)
- 📡 **Kanal takibi:** takip ettiğin kanalların yeni videoları kanalın profiliyle kendiliğinden iner
- ⏯️ **Tam denetim:** duraklat, sürdür, iptal et; her indirmenin kendi günlüğü
- 📋 **Pano yakalama:** kopyaladığın bağlantılar kendiliğinden yakalanır (isteğe bağlı)
- 🔄 **Uygulama içi güncelleme:** ArcFall yeni sürümü haber verir, doğrular ve kurar
- 🧰 **Bileşen kurulumu:** yt-dlp, Deno ve ffmpeg resmi sürümlerinden indirilip doğrulanır
- 🌐 **Türkçe ve İngilizce** arayüz; sistem tepsisine küçülür

## Kurulum

1. [Son sürümden](https://github.com/ArcFallApp/ArcFall/releases/latest) `ArcFall-Setup-<sürüm>.exe` dosyasını indir.
2. Çalıştır. ArcFall ilk açılışta gereken araçları (yt-dlp, Deno, ffmpeg) kurmayı önerir.

Araçları kendin kurmak mı istersin? Bkz. [docs/bilesen-kurulumu.md](docs/bilesen-kurulumu.md).

<details>
<summary><b>Kaynaktan derleme</b></summary>

<br>

Gerekenler: Windows 10/11, [Node.js](https://nodejs.org/) 20.19+ ya da 22.12+,
[Rust](https://www.rust-lang.org/tools/install) 1.77.2+ ve
[Tauri'nin Windows gereksinimleri](https://v2.tauri.app/start/prerequisites/).

```sh
npm ci
npm run dev              # geliştirme modunda çalıştırır
npm run build            # kurulum dosyasını üretir (target/release/setup/ArcFall-Setup-<sürüm>.exe)
npm run dev:setup        # kurulum programını geliştirme modunda açar
npm test                 # arayüz testleri (uygulama + kurulum programı)
cargo test --workspace   # Rust testleri
```

</details>

## Bilinen sorunlar

- **Yalnız Windows 10/11.** macOS ve Linux sürümü henüz yok.
- **Kurulum dosyası kod imzalı değil**, bu yüzden Windows ilk çalıştırmada uyarı gösterir. Ne yapacağın SSS'de.
- **1.0.0'da uygulamanın içindeki GitHub bağlantıları açılmıyor** (**Fikir mi, Sorun mu?**, **Yardım → Proje Sayfası**,
  güncelleme penceresindeki sürüm notları). Bir sonraki sürümde düzeltildi.
- **Kaldırma sonrası `%TEMP%` klasöründe boş bir `arcfall-uninstall-…` klasörü kalıyor.** Zararsız; bir sonraki sürümde düzeltildi.

Başka bir sorun mu buldun ya da bir fikrin mi var? [Bir konu aç](https://github.com/ArcFallApp/ArcFall/issues/new/choose).

## SSS

<details>
<summary><b>Hangi sitelerde çalışır?</b></summary>
<br>

yt-dlp'nin desteklediği her sitede: bkz. <a href="https://github.com/yt-dlp/yt-dlp/blob/master/supportedsites.md">desteklenen siteler listesi</a>.
yt-dlp'n eskiyince ArcFall güncellemeyi önerir.

</details>

<details>
<summary><b>Windows "Bilgisayarınız Windows tarafından korundu" diyor. Güvenli mi?</b></summary>
<br>

Kurulum dosyası henüz kod imzalı değil, bu yüzden SmartScreen uyarı verir. <b>Ek bilgi → Yine de çalıştır</b>'a tıkla.
Her sürümde kurulum dosyasını karşılaştırabileceğin bir <code>.sha256</code> dosyası da bulunur.

</details>

<details>
<summary><b>Güncellemeler nasıl gelir?</b></summary>
<br>

Yeni sürüm çıkınca ArcFall açılışta gösterir; <b>Yardım → Güncellemeleri denetle</b>'den de bakabilirsin.
Güncelleme kurulmadan önce doğrulanır; indirmelerin ve ayarların yerinde kalır.

</details>

<details>
<summary><b>Araçlar nerede durur?</b></summary>
<br>

<code>%APPDATA%\.arcfall\bin</code> klasöründe. ArcFall kaldırılınca silinirler. PATH'e kendin kurduğun araçlar da
çalışır.

</details>

## Lisans

ArcFall [GNU GPL v3.0 ya da sonrası](LICENSE) ile dağıtılır.

yt-dlp, Deno ve ffmpeg ArcFall'a dahil değildir; bilgisayarına kendi resmi sürümlerinden indirilir ve kendi
lisanslarına tabidir.

<br>

<div align="center">
<sub>Geliştiren: <a href="https://github.com/mergenworks">mergenworks</a></sub>
</div>
