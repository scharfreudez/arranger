import test from "node:test";
import assert from "node:assert/strict";

import {
  parseNotAngka,
  renderNotAngkaHtml,
  normalizeNotAngkaText,
} from "../frontend/notangka.js";

test("Parses sharp (/) and flat (\\) not angka tokens accurately", () => {
  const tokens = parseNotAngka("1 1/ 4# 7\\ 3b 0 . |");
  const notes = tokens.filter((t) => t.type === "note");
  assert.equal(notes.length, 5);
  assert.deepEqual(
    notes.map((n) => ({ d: n.digit, a: n.accidental })),
    [
      { d: "1", a: null },
      { d: "1", a: "sharp" },
      { d: "4", a: "sharp" },
      { d: "7", a: "flat" },
      { d: "3", a: "flat" },
    ]
  );
});

test("Parses high and low octave dots combined with sharp/flat", () => {
  const tokens = parseNotAngka("4/' 7\\, 1' 5,");
  const notes = tokens.filter((t) => t.type === "note");
  assert.deepEqual(
    notes.map((n) => ({ d: n.digit, a: n.accidental, o: n.octave })),
    [
      { d: "4", a: "sharp", o: 1 },
      { d: "7", a: "flat", o: -1 },
      { d: "1", a: null, o: 1 },
      { d: "5", a: null, o: -1 },
    ]
  );
});

test("Renders distinct SVG slash orientations for sharp (/) vs flat (\\)", () => {
  const sharpHtml = renderNotAngkaHtml("4/");
  const flatHtml = renderNotAngkaHtml("7\\");

  assert.match(sharpHtml, /class="na-note na-sharp"/);
  assert.match(sharpHtml, /x1="2" y1="15" x2="12" y2="3"/);

  assert.match(flatHtml, /class="na-note na-flat"/);
  assert.match(flatHtml, /x1="2" y1="3" x2="12" y2="15"/);
});

test("Normalizes # and b shorthand into standard slash / and backslash \\ text", () => {
  assert.equal(normalizeNotAngkaText("1 4# 5 7b 1'"), "1 4/ 5 7\\ 1'");
});
