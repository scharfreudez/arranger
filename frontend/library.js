/**
 * Local Saved Arrangements & Event Setlist Library (100% client-side localStorage + JSON backup).
 *
 * Allows musicians to save complete song arrangements tagged with:
 * - eventName (e.g., "Ibadah Minggu Pagi", "Wedding Budi & Ani")
 * - eventDate (ISO YYYY-MM-DD)
 * - setlistNote (e.g., "Lagu Pembuka · WL: Sarah")
 * along with the complete transposed key, edited sections/repeats, chords, Not Angka, and ChordPro lyrics.
 */

export const LIBRARY_STORAGE_KEY = "yt_chord_arranger_saved_library_v1";

/**
 * Generate a compact unique ID for a saved setlist entry.
 * @returns {string}
 */
export function generateEntryId() {
  const rand = Math.random().toString(36).slice(2, 8);
  return `arr_${Date.now().toString(36)}_${rand}`;
}

/**
 * Format an ISO date string (YYYY-MM-DD) into a concise Indonesian display label.
 * @param {string} isoDate
 * @returns {string}
 */
export function formatIndonesianDate(isoDate) {
  if (!isoDate || typeof isoDate !== "string") return "Tanpa tanggal";
  const match = isoDate.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return isoDate;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const months = [
    "Jan", "Feb", "Mar", "Apr", "Mei", "Jun",
    "Jul", "Agu", "Sep", "Okt", "Nov", "Des",
  ];
  const days = ["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"];
  const dt = new Date(Date.UTC(year, month, day));
  if (Number.isNaN(dt.getTime())) return isoDate;
  return `${days[dt.getUTCDay()]}, ${day} ${months[month]} ${year}`;
}

/**
 * Normalize and validate a saved arrangement entry.
 * @param {object} raw
 * @returns {object}
 */
export function normalizeSavedEntry(raw) {
  if (!raw || typeof raw !== "object") {
    throw new Error("Entri simpan tidak valid.");
  }
  const eventName = String(raw.eventName || "").trim();
  if (!eventName) {
    throw new Error("Nama acara wajib diisi.");
  }
  const nowIso = new Date().toISOString();
  return {
    id: String(raw.id || generateEntryId()),
    eventName,
    eventDate: String(raw.eventDate || "").trim(),
    setlistNote: String(raw.setlistNote || "").trim(),
    songTitle: String(raw.songTitle || raw.session?.video?.title || "Tanpa Judul").trim(),
    videoId: String(raw.videoId || raw.session?.video?.video_id || "").trim(),
    activeKey: String(raw.activeKey || "C major").trim(),
    semitones: Number(raw.semitones) || 0,
    targetKeyOverride: raw.targetKeyOverride ? String(raw.targetKeyOverride) : null,
    chordMode: raw.chordMode === "reharm" ? "reharm" : "original",
    chordProText: String(raw.chordProText || ""),
    session: raw.session || null,
    savedAt: String(raw.savedAt || nowIso),
    updatedAt: nowIso,
  };
}

/**
 * Load all saved entries from a Storage-like object (defaults to window.localStorage).
 * @param {Storage} [storage]
 * @returns {Array<object>}
 */
export function loadSavedLibrary(storage) {
  const store = storage || (typeof localStorage !== "undefined" ? localStorage : null);
  if (!store) return [];
  try {
    const raw = store.getItem(LIBRARY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return sortSavedEntries(parsed);
  } catch {
    return [];
  }
}

/**
 * Persist entries array to storage.
 * @param {Array<object>} entries
 * @param {Storage} [storage]
 */
export function persistSavedLibrary(entries, storage) {
  const store = storage || (typeof localStorage !== "undefined" ? localStorage : null);
  if (!store) return;
  store.setItem(LIBRARY_STORAGE_KEY, JSON.stringify(entries));
}

/**
 * Sort saved entries by eventDate descending (newest/upcoming first), then updatedAt descending.
 * @param {Array<object>} entries
 * @returns {Array<object>}
 */
export function sortSavedEntries(entries) {
  return [...entries].sort((a, b) => {
    const da = a.eventDate || "0000-00-00";
    const db = b.eventDate || "0000-00-00";
    if (da !== db) return db.localeCompare(da);
    return String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""));
  });
}

/**
 * Insert or update a saved entry by `id`.
 * @param {Array<object>} entries
 * @param {object} payload
 * @returns {{ entries: Array<object>, saved: object }}
 */
export function upsertSavedEntry(entries, payload) {
  const normalized = normalizeSavedEntry(payload);
  const idx = entries.findIndex((e) => e.id === normalized.id);
  const next = [...entries];
  if (idx >= 0) {
    normalized.savedAt = entries[idx].savedAt || normalized.savedAt;
    next[idx] = normalized;
  } else {
    next.unshift(normalized);
  }
  return { entries: sortSavedEntries(next), saved: normalized };
}

/**
 * Remove a saved entry by ID.
 * @param {Array<object>} entries
 * @param {string} id
 * @returns {Array<object>}
 */
export function deleteSavedEntry(entries, id) {
  return entries.filter((e) => e.id !== id);
}

/**
 * Filter saved entries by search text (eventName, songTitle, setlistNote) and/or eventDate.
 * @param {Array<object>} entries
 * @param {{ query?: string, eventName?: string }} filter
 * @returns {Array<object>}
 */
export function filterSavedEntries(entries, filter = {}) {
  const q = String(filter.query || "").trim().toLowerCase();
  const ev = String(filter.eventName || "").trim().toLowerCase();

  return entries.filter((item) => {
    if (ev && String(item.eventName || "").toLowerCase() !== ev) {
      return false;
    }
    if (!q) return true;
    const haystack = [
      item.eventName,
      item.eventDate,
      item.songTitle,
      item.setlistNote,
      item.activeKey,
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });
}

/**
 * Parse and merge an imported JSON backup file into existing entries without duplicates.
 * @param {Array<object>} existing
 * @param {string} jsonText
 * @returns {{ entries: Array<object>, importedCount: number }}
 */
export function mergeImportedBackup(existing, jsonText) {
  const parsed = JSON.parse(String(jsonText || ""));
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.entries)
      ? parsed.entries
      : null;
  if (!list) {
    throw new Error("Format file backup JSON tidak valid.");
  }

  let current = [...existing];
  let importedCount = 0;
  for (const raw of list) {
    if (!raw || !raw.eventName) continue;
    const res = upsertSavedEntry(current, raw);
    current = res.entries;
    importedCount += 1;
  }
  return { entries: current, importedCount };
}
