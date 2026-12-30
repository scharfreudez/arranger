import test from "node:test";
import assert from "node:assert/strict";

import { slugifyFilename, buildPdfFilename } from "../frontend/pdf-export.js";

test("Generates clean PDF filenames with event name, date, title, and key", () => {
  assert.equal(slugifyFilename("Ibadah Minggu Pagi #1!"), "Ibadah-Minggu-Pagi-1");
  assert.equal(
    buildPdfFilename({
      eventName: "Ibadah Minggu Pagi",
      eventDate: "2026-01-04",
      songTitle: "Kasih Setia",
      activeKey: "A major",
    }),
    "Ibadah-Minggu-Pagi_2026-01-04_Kasih-Setia_Do-A-major.pdf"
  );
  assert.equal(
    buildPdfFilename({ songTitle: "Lagu Baru", activeKey: "Eb major" }),
    "Lagu-Baru_Do-Eb-major.pdf"
  );
});
