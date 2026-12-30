/**
 * Indonesian Not Angka (Cipher Notation / Movable-Do) parser & renderer.
 *
 * Supported syntax:
 * - Natural notes: 1 2 3 4 5 6 7, rest: 0, sustain dot: . , barline: |
 * - Sharp (naik 1/2 nada, garis miring kanan '/'): 1/ 2/ 4/ 5/ 6/ (also accepts 1# 4# etc.)
 * - Flat (turun 1/2 nada, garis miring kiri '\'): 2\ 3\ 5\ 6\ 7\ (also accepts 3b 7b etc.)
 * - Octave markers:
 *     High octave (titik atas): ' or ^ (e.g., 1', 4/', 7\')
 *     Low octave (titik bawah): , or _ (e.g., 5,, 6,)
 *
 * Renders sharp '/' and flat '\' as crisp inline SVG diagonal slashes over the digit so
 * they render accurately on screen AND in browser Print/PDF without needing background graphics.
 */

const TOKEN_RE =
  /([1-7])([/\\#b]?)((?:['^]{1,2}|[,_]{1,2})?)|([0.|()\-])|(\s+)|([^\s]+)/g;

/**
 * Parse a Not Angka notation string into structured tokens.
 * @param {string} input
 * @returns {Array<{ type: "note" | "symbol" | "space" | "text", digit?: string, accidental?: "sharp" | "flat" | null, octave?: number, raw: string }>}
 */
export function parseNotAngka(input) {
  if (!input || typeof input !== "string") return [];
  const tokens = [];
  let match;
  TOKEN_RE.lastIndex = 0;

  while ((match = TOKEN_RE.exec(input)) !== null) {
    const [raw, digit, accRaw, octRaw, symbol, space, other] = match;
    if (digit) {
      let accidental = null;
      if (accRaw === "/" || accRaw === "#") accidental = "sharp";
      else if (accRaw === "\\" || accRaw === "b") accidental = "flat";

      let octave = 0;
      if (octRaw) {
        if (octRaw.startsWith("'") || octRaw.startsWith("^")) {
          octave = octRaw.length;
        } else if (octRaw.startsWith(",") || octRaw.startsWith("_")) {
          octave = -octRaw.length;
        }
      }
      tokens.push({ type: "note", digit, accidental, octave, raw });
    } else if (symbol) {
      tokens.push({ type: "symbol", raw: symbol });
    } else if (space) {
      tokens.push({ type: "space", raw: space });
    } else if (other) {
      tokens.push({ type: "text", raw: other });
    }
  }
  return tokens;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Render a Not Angka string into HTML with authentic diagonal slashes for sharp (/) and flat (\)
 * and crisp dots above/below for octaves.
 * @param {string} input
 * @returns {string}
 */
export function renderNotAngkaHtml(input) {
  const tokens = parseNotAngka(input);
  if (!tokens.length) return "";

  return tokens
    .map((tok) => {
      if (tok.type === "space") {
        return `<span class="na-space">${" ".repeat(Math.min(tok.raw.length, 4))}</span>`;
      }
      if (tok.type === "symbol") {
        if (tok.raw === "|") {
          return `<span class="na-barline" aria-hidden="true">|</span>`;
        }
        return `<span class="na-symbol">${escapeHtml(tok.raw)}</span>`;
      }
      if (tok.type === "text") {
        return `<span class="na-text">${escapeHtml(tok.raw)}</span>`;
      }

      // Note token (1..7)
      const accClass =
        tok.accidental === "sharp"
          ? " na-sharp"
          : tok.accidental === "flat"
            ? " na-flat"
            : "";

      const topDots =
        tok.octave > 0
          ? `<span class="na-oct-top" aria-hidden="true">${"•".repeat(Math.min(tok.octave, 2))}</span>`
          : "";
      const bottomDots =
        tok.octave < 0
          ? `<span class="na-oct-bot" aria-hidden="true">${"•".repeat(Math.min(Math.abs(tok.octave), 2))}</span>`
          : "";

      // Crisp SVG slash across the digit (explicit width/height for html2canvas & PDF fidelity)
      let slashSvg = "";
      if (tok.accidental === "sharp") {
        slashSvg = `<svg class="na-slash-svg" width="14" height="18" viewBox="0 0 14 18" aria-hidden="true"><line x1="2" y1="15" x2="12" y2="3" stroke="#1b6c80" stroke-width="1.6" stroke-linecap="round"/></svg>`;
      } else if (tok.accidental === "flat") {
        slashSvg = `<svg class="na-slash-svg" width="14" height="18" viewBox="0 0 14 18" aria-hidden="true"><line x1="2" y1="3" x2="12" y2="15" stroke="#1b6c80" stroke-width="1.6" stroke-linecap="round"/></svg>`;
      }

      const accLabel =
        tok.accidental === "sharp" ? " sharp" : tok.accidental === "flat" ? " flat" : "";
      return `<span class="na-note${accClass}" title="Not ${tok.digit}${accLabel}">${topDots}<span class="na-digit">${tok.digit}</span>${slashSvg}${bottomDots}</span>`;
    })
    .join("");
}

/**
 * Normalize Not Angka shorthand (# -> /, b -> \) for clean plain-text export.
 * @param {string} input
 * @returns {string}
 */
export function normalizeNotAngkaText(input) {
  const tokens = parseNotAngka(input);
  return tokens
    .map((tok) => {
      if (tok.type !== "note") return tok.raw;
      const acc = tok.accidental === "sharp" ? "/" : tok.accidental === "flat" ? "\\" : "";
      const oct =
        tok.octave > 0
          ? "'".repeat(tok.octave)
          : tok.octave < 0
            ? ",".repeat(Math.abs(tok.octave))
            : "";
      return `${tok.digit}${acc}${oct}`;
    })
    .join("");
}
