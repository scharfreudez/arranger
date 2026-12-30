/**
 * Pure client-side music theory transposition engine for yt-chord-arranger.
 *
 * Features:
 * - Semitone transposition (-11..+11 or arbitrary integer)
 * - Accurate slash chord handling (e.g., G/B + 2 = A/C#, D/F# + 1 = Eb/G)
 * - Full extension & alteration preservation (maj7, m7b5, sus4, add9, 6/9, b9, #11)
 * - Key-aware enharmonic spelling (# vs b) matched to target musical key
 * - ChordPro bracket transposition ([C]Lyrics [G/B]here) 100% locally in browser
 * - Inline progression string transposition ("C -> C#dim7 -> D/F#")
 */

export const SHARP_NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
export const FLAT_NOTES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];

/** Canonical 12-key display list for dropdowns (major roots, balanced # / b spellings). */
export const KEY_OPTIONS = [
  { label: "C", value: "C", pc: 0, accidental: "sharp" },
  { label: "Db / C#", value: "Db", pc: 1, accidental: "flat" },
  { label: "D", value: "D", pc: 2, accidental: "sharp" },
  { label: "Eb", value: "Eb", pc: 3, accidental: "flat" },
  { label: "E", value: "E", pc: 4, accidental: "sharp" },
  { label: "F", value: "F", pc: 5, accidental: "flat" },
  { label: "F# / Gb", value: "F#", pc: 6, accidental: "sharp" },
  { label: "G", value: "G", pc: 7, accidental: "sharp" },
  { label: "Ab", value: "Ab", pc: 8, accidental: "flat" },
  { label: "A", value: "A", pc: 9, accidental: "sharp" },
  { label: "Bb", value: "Bb", pc: 10, accidental: "flat" },
  { label: "B", value: "B", pc: 11, accidental: "sharp" },
];

const NOTE_TO_PC = {
  C: 0,
  "B#": 0,
  "C#": 1,
  Db: 1,
  D: 2,
  "D#": 3,
  Eb: 3,
  E: 4,
  Fb: 4,
  F: 5,
  "E#": 5,
  "F#": 6,
  Gb: 6,
  G: 7,
  "G#": 8,
  Ab: 8,
  A: 9,
  "A#": 10,
  Bb: 10,
  B: 11,
  Cb: 11,
};

// Keys conventionally spelled with flats
const FLAT_MAJOR_KEYS = new Set(["F", "Bb", "Eb", "Ab", "Db", "Gb", "Cb"]);
const FLAT_MINOR_KEYS = new Set(["D", "G", "C", "F", "Bb", "Eb", "Ab"]);

// Canonical root spelling per pitch class when shifting without an explicit flat/sharp name
const CANONICAL_MAJOR_BY_PC = ["C", "Db", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
const CANONICAL_MINOR_BY_PC = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "G#", "A", "Bb", "B"];

/**
 * Normalize modulo to [0, 11].
 * @param {number} n
 * @returns {number}
 */
export function mod12(n) {
  return ((n % 12) + 12) % 12;
}

/**
 * Parse a key string like "G major", "F# minor", "Bbm", "Eb" into tonic, pitch class, and mode.
 * @param {string} keyStr
 * @returns {{ tonic: string, pc: number, mode: "major" | "minor" } | null}
 */
export function parseKey(keyStr) {
  if (!keyStr || typeof keyStr !== "string") return null;
  const trimmed = keyStr.trim();
  const match = trimmed.match(/^([A-G](?:#|b)?)\s*(major|maj|minor|min|m)?$/i);
  if (!match) return null;

  const rawTonic = match[1][0].toUpperCase() + (match[1][1] || "");
  const pc = NOTE_TO_PC[rawTonic];
  if (pc === undefined) return null;

  const modeToken = (match[2] || "").toLowerCase();
  const mode = modeToken === "m" || modeToken === "min" || modeToken === "minor" ? "minor" : "major";
  return { tonic: rawTonic, pc, mode };
}

/**
 * Determine whether a musical key prefers "flat" or "sharp" enharmonic spelling.
 * @param {string | null | undefined} targetKey
 * @returns {"flat" | "sharp"}
 */
export function getAccidentalPreference(targetKey) {
  const parsed = parseKey(targetKey);
  if (!parsed) return "sharp";

  if (parsed.tonic.includes("b")) return "flat";
  if (parsed.tonic.includes("#")) return "sharp";

  if (parsed.mode === "minor") {
    return FLAT_MINOR_KEYS.has(parsed.tonic) ? "flat" : "sharp";
  }
  return FLAT_MAJOR_KEYS.has(parsed.tonic) ? "flat" : "sharp";
}

/**
 * Compute the resulting key string after shifting a source key by `semitones`.
 * @param {string} sourceKey
 * @param {number} semitones
 * @returns {string}
 */
export function transposeKey(sourceKey, semitones) {
  const parsed = parseKey(sourceKey);
  if (!parsed) return sourceKey || "C major";
  const newPc = mod12(parsed.pc + semitones);
  const newTonic =
    parsed.mode === "minor" ? CANONICAL_MINOR_BY_PC[newPc] : CANONICAL_MAJOR_BY_PC[newPc];
  return `${newTonic} ${parsed.mode}`;
}

/**
 * Compute signed semitone offset in [-6, +6] (or [0, 11]) from sourceKey to targetKey.
 * @param {string} sourceKey
 * @param {string} targetKey
 * @returns {number}
 */
export function semitonesBetweenKeys(sourceKey, targetKey) {
  const src = parseKey(sourceKey);
  const dst = parseKey(targetKey);
  if (!src || !dst) return 0;
  let diff = mod12(dst.pc - src.pc);
  if (diff > 6) diff -= 12;
  return diff;
}

/**
 * Transpose a single pitch note (e.g. "F#", "Bb") by semitones using the given accidental style.
 * @param {string} note
 * @param {number} semitones
 * @param {"sharp" | "flat"} accidental
 * @returns {string}
 */
export function transposeNote(note, semitones, accidental = "sharp") {
  if (!note) return note;
  const normalized = note[0].toUpperCase() + (note.slice(1) || "");
  const pc = NOTE_TO_PC[normalized];
  if (pc === undefined) return note;

  const targetPc = mod12(pc + semitones);
  const table = accidental === "flat" ? FLAT_NOTES : SHARP_NOTES;
  return table[targetPc];
}

/**
 * Parse a chord symbol into `{ root, quality, bass }`.
 * Carefully avoids splitting chord qualities like `C6/9` where `/9` is NOT a bass note.
 * @param {string} chordStr
 * @returns {{ root: string, quality: string, bass: string | null } | null}
 */
export function parseChord(chordStr) {
  if (!chordStr || typeof chordStr !== "string") return null;
  const trimmed = chordStr.trim();
  if (!trimmed || /^(N\.?C\.?|NC|-|—)$/i.test(trimmed)) return null;

  // Match optional trailing slash bass note (/A..G with optional # or b)
  let mainPart = trimmed;
  let bass = null;
  const slashMatch = trimmed.match(/^(.*)\/([A-G](?:#|b)?)$/);
  if (slashMatch) {
    mainPart = slashMatch[1];
    bass = slashMatch[2];
  }

  // Match root note and remaining quality/extensions
  const rootMatch = mainPart.match(/^([A-G](?:#|b)?)(.*)$/);
  if (!rootMatch) return null;

  const root = rootMatch[1];
  const quality = rootMatch[2] || "";
  if (NOTE_TO_PC[root] === undefined) return null;
  if (bass && NOTE_TO_PC[bass] === undefined) return null;

  // Validate that quality looks like real chord notation (prevents mangling regular prose words)
  if (
    quality &&
    !/^(?:maj|min|m|M|dim|aug|sus|add|\+|°|ø|o|\d|\(|\)|#|b|-|\/)+$/.test(quality)
  ) {
    return null;
  }

  return { root, quality, bass };
}

/**
 * Transpose a chord symbol accurately, preserving extensions and slash bass notes,
 * with enharmonic spelling matched to `targetKey` (or `accidental` override).
 *
 * @param {string} chordStr - e.g. "G/B", "F#m7b5", "Cmaj7", "Asus4", "C6/9"
 * @param {number} semitones - integer semitone offset (e.g. +2, -1)
 * @param {object} [options]
 * @param {string} [options.targetKey] - e.g. "A major", "Eb major", "F major", "Bb"
 * @param {"sharp" | "flat"} [options.accidental] - explicit accidental override
 * @returns {string}
 */
export function transposeChord(chordStr, semitones, options = {}) {
  if (!chordStr || typeof chordStr !== "string") return chordStr;
  const parsed = parseChord(chordStr);
  if (!parsed) return chordStr;

  const shift = Number(semitones) || 0;
  let accidental = options.accidental;
  if (!accidental) {
    if (options.targetKey) {
      accidental = getAccidentalPreference(options.targetKey);
    } else if (shift === 0) {
      // Keep original spelling when no shift and no explicit target key
      accidental =
        parsed.root.includes("b") || (parsed.bass && parsed.bass.includes("b"))
          ? "flat"
          : "sharp";
    } else {
      // Derive a sensible default from the transposed root's canonical spelling
      const newRootPc = mod12(NOTE_TO_PC[parsed.root] + shift);
      const canonical = CANONICAL_MAJOR_BY_PC[newRootPc];
      accidental = getAccidentalPreference(canonical);
    }
  }

  if (shift === 0 && !options.targetKey && !options.accidental) {
    return chordStr;
  }

  const newRoot = transposeNote(parsed.root, shift, accidental);
  const newBass = parsed.bass ? transposeNote(parsed.bass, shift, accidental) : null;
  return newBass ? `${newRoot}${parsed.quality}/${newBass}` : `${newRoot}${parsed.quality}`;
}

/**
 * Transpose every `[Chord]` marker inside a ChordPro formatted string locally in the browser.
 * Directives like `{title: ...}` or `{comment: ...}` are left untouched.
 *
 * @param {string} chordProText
 * @param {number} semitones
 * @param {object} [options]
 * @returns {string}
 */
export function transposeChordPro(chordProText, semitones, options = {}) {
  if (!chordProText || typeof chordProText !== "string") return "";
  return chordProText.replace(/\[([^\]]+)\]/g, (fullMatch, token) => {
    const trimmed = token.trim();
    const parsed = parseChord(trimmed);
    if (!parsed) return fullMatch;
    return `[${transposeChord(trimmed, semitones, options)}]`;
  });
}

/**
 * Transpose chord tokens inside an arrangement progression string such as
 * "C -> C#dim7 -> D/F#" or "G - G7/B - Cmaj7".
 *
 * @param {string} text
 * @param {number} semitones
 * @param {object} [options]
 * @returns {string}
 */
export function transposeProgressionText(text, semitones, options = {}) {
  if (!text || typeof text !== "string") return "";
  return text.replace(
    /\b([A-G](?:#|b)?(?:maj|min|m|M|dim|aug|sus|add)?[0-9#b()ø°+-]*(?:\/[A-G](?:#|b)?)?)(?=\s|$|->|,|\)|\|)/g,
    (token) => {
      const parsed = parseChord(token);
      if (!parsed) return token;
      return transposeChord(token, semitones, options);
    }
  );
}

/**
 * Parse a ChordPro text block into structured lines for clean rendered rehearsal view / printing.
 * Each lyric line becomes an array of `{ chord, lyric }` segments.
 *
 * @param {string} chordProText
 * @param {number} semitones
 * @param {object} [options]
 * @returns {Array<{ type: "directive" | "section" | "lyric" | "empty", text?: string, segments?: Array<{ chord: string, lyric: string }> }>}
 */
export function parseChordProLines(chordProText, semitones = 0, options = {}) {
  if (!chordProText || typeof chordProText !== "string") return [];
  const transposed = transposeChordPro(chordProText, semitones, options);
  const rawLines = transposed.replace(/\r\n/g, "\n").split("\n");

  return rawLines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed) {
      return { type: "empty" };
    }

    // Shorthand Not Angka line: "n: 1 2 3 4/ 5"
    const shortNaMatch = trimmed.match(/^n:\s*(.*)$/i);
    if (shortNaMatch) {
      return { type: "notangka", text: shortNaMatch[1].trim() };
    }

    // ChordPro directive: {comment: Chorus}, {c: Verse 1}, {n: 3 4/ 5 7\ 1'}
    const dirMatch = trimmed.match(/^\{([^:}]+)(?::\s*(.*))?\}$/);
    if (dirMatch) {
      const key = dirMatch[1].trim().toLowerCase();
      const val = (dirMatch[2] || "").trim();
      if (key === "n" || key === "not" || key === "notangka") {
        return { type: "notangka", text: val };
      }
      if (key === "c" || key === "comment" || key === "soc" || key === "start_of_chorus") {
        return { type: "section", text: val || "Chorus" };
      }
      return { type: "directive", text: val ? `${dirMatch[1].trim()}: ${val}` : dirMatch[1].trim() };
    }

    // Parse [Chord]lyric pairs
    const segments = [];
    const regex = /\[([^\]]+)\]/g;
    let lastIndex = 0;
    let match;
    let pendingChord = "";

    while ((match = regex.exec(line)) !== null) {
      const textBefore = line.slice(lastIndex, match.index);
      if (textBefore || pendingChord) {
        segments.push({ chord: pendingChord, lyric: textBefore });
      }
      pendingChord = match[1].trim();
      lastIndex = regex.lastIndex;
    }

    const tail = line.slice(lastIndex);
    if (tail || pendingChord) {
      segments.push({ chord: pendingChord, lyric: tail });
    }

    return { type: "lyric", segments };
  });
}
