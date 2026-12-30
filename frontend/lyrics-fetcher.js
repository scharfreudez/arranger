/**
 * 100% Client-Side Lyrics Fetcher (LRCLIB public CORS API) & Beat/Timestamp Chord Aligner.
 *
 * PRIVACY GUARANTEE (Anti-Blokir Lirik):
 * - Runs 100% inside the user's browser; lyrics are NEVER sent to backend or Claude/LLM APIs.
 * - Uses lrclib.net (free, open, no API key, Access-Control-Allow-Origin: *).
 * - Aligns synced LRC timestamps directly with detected/section chord timestamps so chords
 *   appear accurately above the matching lyric syllables/beats.
 */

const LRCLIB_SEARCH_URL = "https://lrclib.net/api/search";

/**
 * Expand common Indonesian lyric contractions (e.g. T'rima -> Terima, S'gala -> Segala, S'lalu -> Selalu).
 * @param {string} text
 * @returns {string}
 */
export function expandIndonesianContractions(text) {
  if (!text || typeof text !== "string") return "";
  return text
    .replace(/\bT['’]rima\b/gi, "Terima")
    .replace(/\bS['’]gala\b/gi, "Segala")
    .replace(/\bS['’]lalu\b/gi, "Selalu")
    .replace(/\bS['’]lama/gi, "Selama")
    .replace(/\bS['’]perti\b/gi, "Seperti")
    .replace(/\bB['’]ri/gi, "Beri")
    .replace(/\bK['’]rajaan\b/gi, "Kerajaan")
    .replace(/\bK['’]muliaan\b/gi, "Kemuliaan")
    .replace(/\bS['’]bab\b/gi, "Sebab")
    .replace(/\bT['’]lah\b/gi, "Telah");
}

/**
 * Clean noisy YouTube video titles into a clean song search query.
 * e.g. "Kasih SetiaMu - True Worshippers (Official Lyric Video) [HD]" -> "Kasih SetiaMu True Worshippers"
 * @param {string} title
 * @returns {string}
 */
export function cleanYouTubeTitleForLyrics(title) {
  if (!title || typeof title !== "string") return "";
  return title
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\((?:[^)]*(?:official|lyric|lirik|video|audio|live|mv|hd|4k|cover|chord|karaoke|acoustic|akustik|worship|session|ver|version|feat|ft)[^)]*)\)/gi, " ")
    .replace(/\b(?:official\s+music\s+video|official\s+lyric\s+video|official\s+video|official\s+audio|music\s+video|lyric\s+video|lirik\s+lagu|full\s+album|with\s+lyrics|hd|4k)\b/gi, " ")
    .replace(/[|•·—–/]+/g, " ")
    .replace(/\s+-\s+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Extract clean lyrics & section headings (Verse, Pre-Chorus, Chorus, Bridge, etc.)
 * from a pasted YouTube video description, automatically removing URLs, social links,
 * streaming credits, hashtags, and production notes.
 * @param {string} rawText
 * @returns {string}
 */
export function extractLyricsFromDescription(rawText) {
  if (!rawText || typeof rawText !== "string") return "";
  const lines = rawText.replace(/\r\n/g, "\n").split("\n");
  const noiseRe =
    /(?:https?:\/\/|www\.|spotify|apple\s*music|joox|deezer|youtube\s*music|instagram|tiktok|facebook|twitter|subscribe|follow\s+us|copyright|©|℗|published\s+by|produced\s+by|written\s+by|composed\s+by|arranged\s+by|directed\s+by|mixed\s+by|mastered\s+by|executive\s+producer|music\s+director|worship\s+leader|vocal|guitar|bass|drum|keyboard|piano|available\s+on|listen\s+to|dengarkan\s+di|dapatkan\s+di|beli\s+di|chord\s*chart|ccli|isrc|#\w+)/i;
  const sectionRe =
    /^(?:\[?\s*(?:intro|verse\s*\d*|bait\s*\d*|pre[\s-]*chorus\s*\d*|chorus\s*\d*|reff(?:rein)?\s*\d*|bridge\s*\d*|interlude|tag|coda|outro|ending)\s*\]?\s*:?)$/i;

  // Check if the description explicitly marks a "Lyrics" / "Lirik" or first section header
  let startIdx = 0;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (/^(?:lyrics?|lirik)\s*:?$/i.test(t)) {
      startIdx = i + 1;
      break;
    }
    if (sectionRe.test(t)) {
      startIdx = i;
      break;
    }
  }

  const kept = [];
  let consecutiveBlanks = 0;
  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) {
      if (kept.length > 0 && consecutiveBlanks === 0) {
        kept.push("");
      }
      consecutiveBlanks += 1;
      continue;
    }
    consecutiveBlanks = 0;

    if (noiseRe.test(line)) {
      // Stop if we already collected lyrics and hit the credits/links footer
      if (kept.filter(Boolean).length >= 4 && /^(?:written|produced|arranged|published|copyright|©|℗|follow|subscribe|available|listen|dengarkan|credits?)/i.test(line)) {
        break;
      }
      continue;
    }

    // Skip separator lines like "-----" or "====="
    if (/^[-=_*•·~]{3,}$/.test(line)) continue;

    if (sectionRe.test(line)) {
      const cleanHeader = line.replace(/^\[|\]$/g, "").replace(/:$/, "").trim();
      kept.push(`__SECTION__:${cleanHeader}`);
      continue;
    }

    kept.push(line);
  }

  // Trim trailing blanks
  while (kept.length && !kept[kept.length - 1]) kept.pop();
  return kept.join("\n");
}

/**
 * Convert raw pasted lyrics OR a YouTube description into beat-bar ChordPro with chords above lines.
 * Preserves explicit section labels (Verse, Chorus, Bridge) found in the pasted text.
 * @param {string} rawPastedText
 * @param {Array<object>} sections
 * @returns {string}
 */
export function buildChordProFromPastedLyrics(rawPastedText, sections) {
  const cleaned = extractLyricsFromDescription(rawPastedText);
  if (!cleaned) return "";

  // If the user already pasted ChordPro brackets like [G]Saat..., keep it intact!
  if (/\[[A-G](?:#|b)?[^\]]*\]/.test(cleaned)) {
    return cleaned.replace(/^__SECTION__:(.*)$/gm, "{c: $1}");
  }

  const lines = cleaned.split("\n");
  const safeSections =
    sections && sections.length
      ? sections
      : [{ name: "Verse 1", repeat: 1, bars: [{ chord: "C" }, { chord: "G/B" }, { chord: "Am7" }, { chord: "F" }] }];

  const out = [];
  let secCursor = 0;
  let lineInSec = 0;
  let activeChordPool = (safeSections[0].bars || []).map((b) => b.chord).filter((c) => c && c !== "N.C.");
  if (!activeChordPool.length) activeChordPool = ["C", "G/B", "Am7", "F"];
  let hasExplicitHeader = false;

  for (const line of lines) {
    if (!line.trim()) {
      if (out.length && out[out.length - 1] !== "") out.push("");
      if (!hasExplicitHeader && lineInSec > 0) {
        secCursor += 1;
        lineInSec = 0;
        const nextSec = safeSections[secCursor % safeSections.length];
        activeChordPool = (nextSec.bars || []).map((b) => b.chord).filter((c) => c && c !== "N.C.");
        if (!activeChordPool.length) activeChordPool = ["C", "G/B", "Am7", "F"];
      }
      continue;
    }

    if (line.startsWith("__SECTION__:")) {
      hasExplicitHeader = true;
      const headerName = line.slice("__SECTION__:".length).trim();
      const matchedSec = safeSections.find((s) =>
        String(s.name || "").toLowerCase().includes(headerName.toLowerCase().split(/\s+/)[0])
      );
      const secObj = matchedSec || safeSections[secCursor % safeSections.length];
      secCursor += 1;
      lineInSec = 0;
      activeChordPool = (secObj.bars || []).map((b) => b.chord).filter((c) => c && c !== "N.C.");
      if (!activeChordPool.length) activeChordPool = ["C", "G/B", "Am7", "F"];

      if (out.length && out[out.length - 1] !== "") out.push("");
      out.push(`{c: ${headerName} (${secObj.repeat || 1}x)}`);
      continue;
    }

    if (out.length === 0) {
      const firstSec = safeSections[0];
      out.push(`{c: ${firstSec.name} (${firstSec.repeat || 1}x)}`);
    } else if (!hasExplicitHeader && lineInSec === 0 && out[out.length - 1] === "") {
      const secObj = safeSections[secCursor % safeSections.length];
      out.push(`{c: ${secObj.name} (${secObj.repeat || 1}x)}`);
    }

    const c1 = activeChordPool[(lineInSec * 2) % activeChordPool.length];
    const c2 = activeChordPool[(lineInSec * 2 + 1) % activeChordPool.length];
    const slots =
      c2 && c2 !== c1 && line.split(/\s+/).length >= 3
        ? [
            { chord: c1, ratio: 0 },
            { chord: c2, ratio: 0.55 },
          ]
        : [{ chord: c1, ratio: 0 }];
    out.push(`| ${placeChordsInLyricLine(line, slots)} |`);
    lineInSec += 1;
  }

  return out.join("\n").trim();
}

/**
 * Extract shorter primary song title fallback (text before first '-' or '|').
 * @param {string} title
 * @returns {string}
 */
export function extractShortSongTitle(title) {
  if (!title || typeof title !== "string") return "";
  const firstPart = title.split(/[-|–—]/)[0] || title;
  return cleanYouTubeTitleForLyrics(firstPart);
}

/**
 * Parse LRC synced lyrics (`[mm:ss.xx] line text`) into timestamped entries.
 * @param {string} lrcText
 * @returns {Array<{ timeSec: number, text: string }>}
 */
export function parseLrcSyncedLyrics(lrcText) {
  if (!lrcText || typeof lrcText !== "string") return [];
  const results = [];
  const lines = lrcText.replace(/\r\n/g, "\n").split("\n");
  const tagRe = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;

  for (const rawLine of lines) {
    tagRe.lastIndex = 0;
    const times = [];
    let match;
    while ((match = tagRe.exec(rawLine)) !== null) {
      const mins = Number(match[1]);
      const secs = Number(match[2]);
      const frac = match[3] ? Number(match[3].padEnd(3, "0")) / 1000 : 0;
      times.push(mins * 60 + secs + frac);
    }
    const text = rawLine.replace(tagRe, "").trim();
    if (!times.length || !text) continue;
    for (const timeSec of times) {
      results.push({ timeSec: Math.round(timeSec * 100) / 100, text });
    }
  }

  return results.sort((a, b) => a.timeSec - b.timeSec);
}

/**
 * Insert chord tags at proportional word boundaries inside a single lyric line.
 * @param {string} lineText
 * @param {Array<{ chord: string, ratio: number }>} chordSlots
 * @returns {string}
 */
export function placeChordsInLyricLine(lineText, chordSlots) {
  const text = String(lineText || "").trim();
  if (!text) return "";
  if (!chordSlots || !chordSlots.length) return text;

  const words = text.split(/\s+/);
  const placements = new Map(); // wordIndex -> chord string

  for (const slot of chordSlots) {
    const chord = String(slot.chord || "").trim();
    if (!chord || chord === "N.C.") continue;
    const ratio = Math.max(0, Math.min(0.95, Number(slot.ratio) || 0));
    let wordIdx = Math.floor(ratio * words.length);
    wordIdx = Math.max(0, Math.min(words.length - 1, wordIdx));
    // Avoid overwriting an already placed chord at the same word unless it's the only word
    while (placements.has(wordIdx) && wordIdx < words.length - 1) {
      wordIdx += 1;
    }
    if (!placements.has(wordIdx)) {
      placements.set(wordIdx, chord);
    }
  }

  if (!placements.size) return text;

  return words
    .map((w, idx) => (placements.has(idx) ? `[${placements.get(idx)}]${w}` : w))
    .join(" ");
}

/**
 * Flatten section bars into a sorted timeline of `{ start_sec, end_sec, chord, sectionName }`.
 * @param {Array<object>} sections
 * @returns {Array<{ start_sec: number, end_sec: number, chord: string, sectionName: string }>}
 */
function flattenSectionBars(sections) {
  const flat = [];
  for (const sec of sections || []) {
    for (const bar of sec.bars || []) {
      flat.push({
        start_sec: Number(bar.start_sec) || 0,
        end_sec: Number(bar.end_sec) || 0,
        chord: String(bar.chord || "C"),
        sectionName: String(sec.name || "Bagian"),
        repeat: Number(sec.repeat) || 1,
      });
    }
  }
  return flat.sort((a, b) => a.start_sec - b.start_sec);
}

/**
 * Build a ChordPro Lead Sheet aligning synced LRC lyrics with song chord timestamps.
 * Falls back cleanly to distributing section chords over plain lyrics if no LRC timestamps exist.
 *
 * @param {{ syncedLyrics?: string | null, plainLyrics?: string | null }} lyricData
 * @param {Array<object>} sections
 * @param {number} [durationSec]
 * @returns {string}
 */
export function buildChordProFromLyrics(lyricData, sections, durationSec = 180) {
  const flatBars = flattenSectionBars(sections);
  const synced = parseLrcSyncedLyrics(lyricData?.syncedLyrics || "");

  if (synced.length > 0 && flatBars.length > 0) {
    const out = [];
    let lastSection = "";

    // Check if bars have real song-length timestamps matching synced lyrics
    const maxBarEnd = flatBars[flatBars.length - 1]?.end_sec || 0;
    const maxLyricTime = synced[synced.length - 1]?.timeSec || 0;
    const hasMatchingTimestamps = maxBarEnd >= Math.min(30, maxLyricTime * 0.5);

    if (hasMatchingTimestamps) {
      for (let i = 0; i < synced.length; i++) {
        const cur = synced[i];
        const nextTime = i + 1 < synced.length ? synced[i + 1].timeSec : Math.max(cur.timeSec + 4, durationSec);
        const lineDur = Math.max(1.5, nextTime - cur.timeSec);

        // Find active chord at line start and any chord changes inside [cur.timeSec, nextTime)
        const activeAtStart =
          flatBars.find((b) => cur.timeSec >= b.start_sec && cur.timeSec < b.end_sec) ||
          flatBars.reduce((prev, b) => (b.start_sec <= cur.timeSec ? b : prev), flatBars[0]);

        const sectionHeader = `${activeAtStart.sectionName} (${activeAtStart.repeat}x)`;
        if (sectionHeader !== lastSection) {
          if (out.length) out.push("");
          out.push(`{c: ${sectionHeader}}`);
          lastSection = sectionHeader;
        }

        const changes = flatBars.filter(
          (b) => b.start_sec > cur.timeSec + 0.35 && b.start_sec < nextTime - 0.35
        );
        const slots = [{ chord: activeAtStart.chord, ratio: 0 }];
        for (const ch of changes.slice(0, 3)) {
          if (ch.chord !== slots[slots.length - 1].chord) {
            slots.push({
              chord: ch.chord,
              ratio: (ch.start_sec - cur.timeSec) / lineDur,
            });
          }
        }

        out.push(`| ${placeChordsInLyricLine(cur.text, slots)} |`);
      }
      return out.join("\n").trim();
    }
  }

  // Fallback: Plain lyrics (or standalone YouTube mode where audio wasn't analyzed yet)
  // Distribute chords cleanly across stanzas and lines so every line has chords above it.
  const rawPlain =
    lyricData?.plainLyrics ||
    synced.map((s) => s.text).join("\n") ||
    "";
  const stanzas = rawPlain
    .replace(/\r\n/g, "\n")
    .split(/\n\s*\n/)
    .map((block) =>
      block
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
    )
    .filter((lines) => lines.length > 0);

  if (!stanzas.length) return "";

  const safeSections =
    sections && sections.length
      ? sections
      : [{ name: "Verse 1", repeat: 1, bars: [{ chord: "C" }, { chord: "G/B" }, { chord: "Am7" }, { chord: "F" }] }];

  const out = [];
  stanzas.forEach((lines, stIdx) => {
    const sec = safeSections[stIdx % safeSections.length];
    const secLabel =
      stIdx < safeSections.length
        ? `${sec.name} (${sec.repeat || 1}x)`
        : `${stIdx % 2 === 1 ? "Chorus" : `Verse ${Math.floor(stIdx / 2) + 1}`} (${sec.repeat || 1}x)`;
    if (out.length) out.push("");
    out.push(`{c: ${secLabel}}`);

    const secChords = (sec.bars || []).map((b) => b.chord).filter((c) => c && c !== "N.C.");
    const chordPool = secChords.length ? secChords : ["C", "G/B", "Am7", "F"];

    lines.forEach((lineText, lIdx) => {
      const c1 = chordPool[(lIdx * 2) % chordPool.length];
      const c2 = chordPool[(lIdx * 2 + 1) % chordPool.length];
      const slots =
        c2 && c2 !== c1 && lineText.split(/\s+/).length >= 3
          ? [
              { chord: c1, ratio: 0 },
              { chord: c2, ratio: 0.55 },
            ]
          : [{ chord: c1, ratio: 0 }];
      out.push(`| ${placeChordsInLyricLine(lineText, slots)} |`);
    });
  });

  return out.join("\n").trim();
}

/**
 * Search LRCLIB directly from the browser for free lyrics (preferring timestamped syncedLyrics).
 * @param {string} rawTitle
 * @param {number} [targetDurationSec]
 * @returns {Promise<{ trackName: string, artistName: string, syncedLyrics: string | null, plainLyrics: string | null } | null>}
 */
export async function searchLyricsFromLrclib(rawTitle, targetDurationSec = 0) {
  const cleanFull = cleanYouTubeTitleForLyrics(rawTitle);
  const cleanShort = extractShortSongTitle(rawTitle);
  const queries = Array.from(
    new Set(
      [
        cleanFull,
        expandIndonesianContractions(cleanFull),
        cleanShort,
        expandIndonesianContractions(cleanShort),
      ].filter(Boolean)
    )
  );

  for (const q of queries) {
    try {
      const url = `${LRCLIB_SEARCH_URL}?q=${encodeURIComponent(q)}`;
      const res = await fetch(url);
      if (!res.ok) continue;
      const items = await res.json();
      if (!Array.isArray(items) || !items.length) continue;

      // Rank candidates: prefer syncedLyrics + closest duration + non-empty lyrics
      const ranked = items
        .filter((it) => it && (it.syncedLyrics || it.plainLyrics))
        .sort((a, b) => {
          const scoreA =
            (a.syncedLyrics ? 100 : 0) -
            (targetDurationSec && a.duration ? Math.abs(a.duration - targetDurationSec) * 0.5 : 0);
          const scoreB =
            (b.syncedLyrics ? 100 : 0) -
            (targetDurationSec && b.duration ? Math.abs(b.duration - targetDurationSec) * 0.5 : 0);
          return scoreB - scoreA;
        });

      if (ranked.length > 0) {
        const best = ranked[0];
        return {
          trackName: best.trackName || q,
          artistName: best.artistName || "",
          syncedLyrics: best.syncedLyrics || null,
          plainLyrics: best.plainLyrics || null,
        };
      }
    } catch {
      // Try next query variant
    }
  }
  return null;
}
