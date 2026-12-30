import test from "node:test";
import assert from "node:assert/strict";

import {
  cleanYouTubeTitleForLyrics,
  expandIndonesianContractions,
  extractLyricsFromDescription,
  buildChordProFromPastedLyrics,
  parseLrcSyncedLyrics,
  placeChordsInLyricLine,
  buildChordProFromLyrics,
} from "../frontend/lyrics-fetcher.js";

test("Expands Indonesian apostrophe contractions in worship titles", () => {
  assert.equal(expandIndonesianContractions("T'rima Kasih Bapa"), "Terima Kasih Bapa");
  assert.equal(expandIndonesianContractions("S'gala Puji S'lalu B'ri"), "Segala Puji Selalu Beri");
});

test("Extracts clean Verse/Chorus lyrics from a noisy YouTube description", () => {
  const desc = `Listen on Spotify: https://open.spotify.com/track/123
Lyrics:
Verse 1
Baris pertama lagu ini
Baris kedua yang penuh syukur

Chorus
Reff utama yang selalu dinyanyikan
Sampai akhir waktu

Written by Composer Name
Follow us on Instagram: https://instagram.com/example`;

  const cleaned = extractLyricsFromDescription(desc);
  assert.match(cleaned, /__SECTION__:Verse 1/);
  assert.match(cleaned, /Baris pertama lagu ini/);
  assert.match(cleaned, /__SECTION__:Chorus/);
  assert.doesNotMatch(cleaned, /spotify|instagram|Written by/i);

  const chordPro = buildChordProFromPastedLyrics(desc, [
    { name: "Verse 1", repeat: 2, bars: [{ chord: "G" }, { chord: "D/F#" }] },
    { name: "Chorus", repeat: 2, bars: [{ chord: "C" }, { chord: "D" }] },
  ]);
  assert.match(chordPro, /\{c: Verse 1 \(2x\)\}/);
  assert.match(chordPro, /\[G\]Baris/);
  assert.match(chordPro, /\{c: Chorus \(2x\)\}/);
  assert.match(chordPro, /\[C\]Reff/);
});

test("Cleans noisy YouTube titles into clean lyrics queries", () => {
  assert.equal(
    cleanYouTubeTitleForLyrics("Kasih SetiaMu - True Worshippers (Official Lyric Video) [HD]"),
    "Kasih SetiaMu True Worshippers"
  );
  assert.equal(
    cleanYouTubeTitleForLyrics("Coldplay - Fix You (Official Video)"),
    "Coldplay Fix You"
  );
});

test("Parses timestamped LRC synced lyrics accurately", () => {
  const parsed = parseLrcSyncedLyrics("[00:12.50]Saat ku melangkah\n[00:16.00]Di dalam terang-Mu");
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].timeSec, 12.5);
  assert.equal(parsed[0].text, "Saat ku melangkah");
  assert.equal(parsed[1].timeSec, 16);
});

test("Places chords above proportional word positions in a lyric line", () => {
  const res = placeChordsInLyricLine("Saat ku melangkah di dalam terang-Mu", [
    { chord: "G", ratio: 0 },
    { chord: "D/F#", ratio: 0.5 },
  ]);
  assert.equal(res, "[G]Saat ku melangkah [D/F#]di dalam terang-Mu");
});

test("Aligns synced LRC lyrics with chord timeline timestamps into ChordPro", () => {
  const sections = [
    {
      name: "Verse 1",
      repeat: 2,
      bars: [
        { start_sec: 10, end_sec: 14, chord: "G" },
        { start_sec: 14, end_sec: 18, chord: "D/F#" },
        { start_sec: 18, end_sec: 22, chord: "Em7" },
        { start_sec: 22, end_sec: 26, chord: "C" },
      ],
    },
  ];
  const lrc = "[00:10.00]Saat ku melangkah di dalam terang\n[00:18.00]Hati ini bersyukur selalu";
  const output = buildChordProFromLyrics({ syncedLyrics: lrc }, sections, 30);

  assert.match(output, /\{c: Verse 1 \(2x\)\}/);
  assert.match(output, /\[G\]Saat/);
  assert.match(output, /\[D\/F#\]/);
  assert.match(output, /\[Em7\]Hati/);
  assert.match(output, /\[C\]/);
});
