import test from "node:test";
import assert from "node:assert/strict";

import {
  transposeChord,
  transposeKey,
  transposeChordPro,
  transposeProgressionText,
  parseChord,
  getAccidentalPreference,
  semitonesBetweenKeys,
} from "../frontend/transposer.js";

test("Slash chords transpose root and bass accurately", () => {
  // User-specified benchmark: G/B + 2 semitones = A/C#
  assert.equal(transposeChord("G/B", 2, { targetKey: "A major" }), "A/C#");
  assert.equal(transposeChord("G/B", 2), "A/C#");

  // Sharp target key inversions
  assert.equal(transposeChord("D/F#", 2, { targetKey: "E major" }), "E/G#");
  assert.equal(transposeChord("C/E", 7, { targetKey: "G major" }), "G/B");
  assert.equal(transposeChord("G/B", -2, { targetKey: "F major" }), "F/A");

  // Flat target key inversions (must spell Bb, Eb, Ab, Db instead of A#, D#, G#, C#)
  assert.equal(transposeChord("D/F#", 1, { targetKey: "Eb major" }), "Eb/G");
  assert.equal(transposeChord("G/B", 3, { targetKey: "Bb major" }), "Bb/D");
  assert.equal(transposeChord("C/E", 1, { targetKey: "Db major" }), "Db/F");
  assert.equal(transposeChord("F/A", 1, { targetKey: "Gb major" }), "Gb/Bb");
  assert.equal(transposeChord("Am/G", 1, { targetKey: "Bb major" }), "Bbm/Ab");
});

test("Extensions, alterations, and compound 6/9 chords are preserved", () => {
  assert.equal(transposeChord("Cmaj7", 2, { targetKey: "D major" }), "Dmaj7");
  assert.equal(transposeChord("F#m7b5", 2, { targetKey: "A major" }), "G#m7b5");
  assert.equal(transposeChord("F#m7b5", 1, { targetKey: "Eb major" }), "Gm7b5");
  assert.equal(transposeChord("F#m7b5", 3, { targetKey: "Bb major" }), "Am7b5");
  assert.equal(transposeChord("Asus4", 3, { targetKey: "C major" }), "Csus4");
  assert.equal(transposeChord("Asus4", 1, { targetKey: "Bb major" }), "Bbsus4");
  assert.equal(transposeChord("B7b9", -2, { targetKey: "G major" }), "A7b9");
  assert.equal(transposeChord("Dadd9/F#", 3, { targetKey: "F major" }), "Fadd9/A");

  // 6/9 must NOT treat /9 as a slash bass note
  assert.equal(transposeChord("C6/9", 2, { targetKey: "D major" }), "D6/9");
  assert.equal(transposeChord("C6/9/G", 2, { targetKey: "D major" }), "D6/9/A");
  assert.deepEqual(parseChord("C6/9"), { root: "C", quality: "6/9", bass: null });

  // No-chord tokens stay unchanged
  assert.equal(transposeChord("N.C.", 5, { targetKey: "F major" }), "N.C.");
});

test("Enharmonic preference matches major and minor target keys", () => {
  assert.equal(getAccidentalPreference("C major"), "sharp");
  assert.equal(getAccidentalPreference("G major"), "sharp");
  assert.equal(getAccidentalPreference("A major"), "sharp");
  assert.equal(getAccidentalPreference("E major"), "sharp");
  assert.equal(getAccidentalPreference("F# major"), "sharp");

  assert.equal(getAccidentalPreference("F major"), "flat");
  assert.equal(getAccidentalPreference("Bb major"), "flat");
  assert.equal(getAccidentalPreference("Eb major"), "flat");
  assert.equal(getAccidentalPreference("Ab major"), "flat");
  assert.equal(getAccidentalPreference("Db major"), "flat");
  assert.equal(getAccidentalPreference("D minor"), "flat");
  assert.equal(getAccidentalPreference("G minor"), "flat");
  assert.equal(getAccidentalPreference("C minor"), "flat");

  // Same semitone shift (+1 from A -> Bb vs A#) obeys target key
  assert.equal(transposeChord("A", 1, { targetKey: "F major" }), "Bb");
  assert.equal(transposeChord("A", 1, { targetKey: "B major" }), "A#");
  assert.equal(transposeChord("F#m7", 0, { targetKey: "Gb major" }), "Gbm7");
  assert.equal(transposeChord("Gbm7", 0, { targetKey: "A major" }), "F#m7");
});

test("Key transposition and semitone distance calculation", () => {
  assert.equal(transposeKey("G major", 2), "A major");
  assert.equal(transposeKey("G major", 1), "Ab major");
  assert.equal(transposeKey("C major", 5), "F major");
  assert.equal(transposeKey("E minor", 3), "G minor");
  assert.equal(semitonesBetweenKeys("G major", "A major"), 2);
  assert.equal(semitonesBetweenKeys("C major", "Bb major"), -2);
});

test("ChordPro local lyrics transposition preserves text and directives", () => {
  const input = "{c: Chorus}\n[C]Lirik [G/B]lagu [Am7]indah [F#m7b5]di sini [Gsus4]";
  const output = transposeChordPro(input, 2, { targetKey: "D major" });
  assert.equal(
    output,
    "{c: Chorus}\n[D]Lirik [A/C#]lagu [Bm7]indah [G#m7b5]di sini [Asus4]"
  );

  // Flat key transposition of ChordPro
  const outputFlat = transposeChordPro("[C]Satu [G/B]hati [F]bersama", 3, {
    targetKey: "Eb major",
  });
  assert.equal(outputFlat, "[Eb]Satu [Bb/D]hati [Ab]bersama");
});

test("Progression strings inside AI suggestions transpose cleanly", () => {
  assert.equal(
    transposeProgressionText("G -> G7/B -> Cmaj7", 2, { targetKey: "A major" }),
    "A -> A7/C# -> Dmaj7"
  );
  assert.equal(
    transposeProgressionText("C -> C#dim7 -> D/F#", 1, { targetKey: "Eb major" }),
    "Db -> Ddim7 -> Eb/G"
  );
});
