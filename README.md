# yt-chord-arranger (100% Gratis — Antigravity / Claude Chat)

Aplikasi web lokal untuk mengekstrak progresi chord dari URL YouTube, melakukan transpose secara presisi di browser (termasuk slash chord & enharmonic), serta menyusun aransemen keyboard/band **100% gratis tanpa API key berbayar** menggunakan **Local Music-Theory Engine** + **Bridge Antigravity / Claude Chat** (tanpa pernah mengirim lirik lagu).

## Alur Gratis Tanpa Biaya API

1. **Otomatis & Gratis di Lokal:** Saat URL YouTube dianalisis, `librosa` mengekstrak BPM, key, dan progresi chord, lalu engine lokal otomatis membersihkan glitch, membagi bagian lagu (`Intro`, `Verse`, `Chorus`, `Bridge`, `Outro`), dan menghasilkan saran *passing chord*, *voicing*, *overtone*, dan *medley*.
2. **Aransemen Mendalam via Antigravity / Claude Chat (Rp 0):**
   - Buka tab **Bridge Antigravity / Claude (Gratis)** (atau klik **Salin ke Antigravity / Claude** di bilah Chord Grid).
   - Klik **Salin Prompt** — prompt hanya berisi JSON harmonik murni (`bpm`, `detected_key`, `time_signature`, `chord_timeline`), **tanpa lirik & tanpa judul**.
   - Tempel ke chat **Antigravity** atau **Claude** Anda, lalu salin balasan JSON-nya ke kotak Langkah 2 dan klik **Terapkan ke Chord Grid**.
   - Hasil otomatis tersimpan di `localStorage` per `video_id`.

## Kebijakan Anti-Blokir Lirik (Zero-Lyrics)

- Prompt AI dan schema backend (`AIHarmonicInput`, `extra="forbid"`) **hanya** mengizinkan `bpm`, `detected_key`, `time_signature`, dan `chord_timeline` (`start_sec`, `end_sec`, `chord`).
- Tab **Catatan & Lirik Lokal (ChordPro)** 100% diproses dan disimpan di browser (`localStorage` + `transposer.js`).

## Cara Menjalankan

```powershell
cd "c:\Users\inand\.gemini\Project - Digital apps\yt-chord-arranger"
.\start.ps1
```
*(Atau klik dua kali `start.bat`)*

Buka browser ke **http://127.0.0.1:5173** (atau **http://127.0.0.1:8000**).

## Unit Test `transposer.js`

```powershell
node --test tests/transposer.test.mjs
```
