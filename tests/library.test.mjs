import test from "node:test";
import assert from "node:assert/strict";

import {
  upsertSavedEntry,
  deleteSavedEntry,
  filterSavedEntries,
  mergeImportedBackup,
  formatIndonesianDate,
} from "../frontend/library.js";

test("Upsert saves new event entry and sorts by eventDate descending", () => {
  let list = [];
  ({ entries: list } = upsertSavedEntry(list, {
    id: "e1",
    eventName: "Ibadah Minggu Pagi",
    eventDate: "2026-01-04",
    songTitle: "Lagu Pembuka",
    activeKey: "G major",
    semitones: 0,
  }));
  ({ entries: list } = upsertSavedEntry(list, {
    id: "e2",
    eventName: "Natal Pemuda",
    eventDate: "2026-12-25",
    songTitle: "O Holy Night",
    activeKey: "A major",
    semitones: 2,
  }));

  assert.equal(list.length, 2);
  assert.equal(list[0].id, "e2");
  assert.equal(list[1].id, "e1");

  // Update existing entry in place
  ({ entries: list } = upsertSavedEntry(list, {
    id: "e1",
    eventName: "Ibadah Minggu Pagi",
    eventDate: "2026-01-04",
    songTitle: "Lagu Pembuka (Revisi)",
    activeKey: "A major",
    semitones: 2,
  }));
  assert.equal(list.length, 2);
  assert.equal(list.find((x) => x.id === "e1").songTitle, "Lagu Pembuka (Revisi)");
});

test("Filters saved entries by event name and free-text query", () => {
  let list = [];
  ({ entries: list } = upsertSavedEntry(list, {
    id: "a",
    eventName: "Ibadah Minggu",
    eventDate: "2026-02-01",
    songTitle: "Kasih Setia",
    setlistNote: "WL: Sarah",
    activeKey: "F major",
  }));
  ({ entries: list } = upsertSavedEntry(list, {
    id: "b",
    eventName: "Wedding Budi",
    eventDate: "2026-02-14",
    songTitle: "Perfect",
    setlistNote: "Akustik Piano",
    activeKey: "Ab major",
  }));

  assert.equal(filterSavedEntries(list, { eventName: "Wedding Budi" }).length, 1);
  assert.equal(filterSavedEntries(list, { query: "sarah" }).length, 1);
  assert.equal(filterSavedEntries(list, { query: "2026-02-14" })[0].id, "b");
  assert.equal(deleteSavedEntry(list, "a").length, 1);
});

test("Merges JSON backup cleanly and formats Indonesian dates", () => {
  const backup = JSON.stringify({
    version: 1,
    entries: [
      {
        id: "imp1",
        eventName: "Latihan Kamis",
        eventDate: "2026-03-12",
        songTitle: "Medley Pujian",
        activeKey: "D major",
      },
    ],
  });
  const { entries, importedCount } = mergeImportedBackup([], backup);
  assert.equal(importedCount, 1);
  assert.equal(entries[0].eventName, "Latihan Kamis");
  assert.equal(formatIndonesianDate("2026-01-04"), "Min, 4 Jan 2026");
});
