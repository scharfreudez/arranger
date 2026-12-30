import {
  KEY_OPTIONS,
  parseKey,
  transposeKey,
  semitonesBetweenKeys,
  transposeChord,
  transposeProgressionText,
  parseChordProLines,
} from "./transposer.js";
import { renderNotAngkaHtml, normalizeNotAngkaText } from "./notangka.js";
import {
  loadSavedLibrary,
  persistSavedLibrary,
  upsertSavedEntry,
  deleteSavedEntry,
  filterSavedEntries,
  mergeImportedBackup,
  formatIndonesianDate,
  generateEntryId,
} from "./library.js";
import { buildPdfFilename, downloadHtmlAsPdf } from "./pdf-export.js";
import {
  cleanYouTubeTitleForLyrics,
  searchLyricsFromLrclib,
  buildChordProFromLyrics,
  buildChordProFromPastedLyrics,
} from "./lyrics-fetcher.js";

// Only attempt local FastAPI backend when running on loopback (127.0.0.1 / localhost)
const IS_LOCALHOST =
  window.location.hostname === "127.0.0.1" || window.location.hostname === "localhost";
const API_BASE = !IS_LOCALHOST
  ? null
  : window.location.port === "8000"
    ? ""
    : "http://127.0.0.1:8000";

const STORAGE_PREFIX = "yt_chord_arranger_chordpro_v1:";
const ARRANGEMENT_STORAGE_PREFIX = "yt_chord_arranger_ai_json_v1:";
const CUSTOM_SECTIONS_STORAGE_PREFIX = "yt_chord_arranger_sections_v1:";

const SAMPLE_CHORDPRO_DEFAULT = `{c: Intro (1x)}
n: | 0 3 4/ 5 | 5 4 3 2 | 1 7, 6, 7\\ | 1 . . 0 |
| [G](Pad hangat)   | [D/F#](Bass turun)   | [Em7](Instrumental)   | [C](Masuk bait)   |

{c: Verse 1 (2x)}
n: | 0 3 4/ 5 | 5 4 3 2 | 1 7, 6, 7\\ | 1 . . 0 |
| [G]Saat ku melang- | [D/F#]kah di da- | [Em7]lam terang-Mu | [C]se-la-lu |

{c: Pre-Chorus (1x)}
n: | 0 6, 7, 1 | 2 3 4/ 5 | 5 . 4 3 | 2 . . 0 |
| [Am7]Hati i-ni | [G/B]ber-syu-kur | [C]angkat pu- | [Dsus4]ji-an |

{c: Chorus (2x)}
n: | 5 5/ 6 5 | 3 4 5 1' | 7\\ 6 5 4/ | 5 . . 0 |
| [G]Na-da in-dah | [C]me-nga-lir | [Em7]di se-ti-ap | [D]wak-tu |

{c: Bridge (1x)}
n: | 0 4/ 5 6 | 7 . 6 5/ | 6 . 5 3 | 4 . 5 . |
| [F#m7b5]Ku per-ca-ya | [B7]jan-ji-Mu | [Em7]te-tap se-ti-a | [C/D]s'la-ma-nya |`;

const CHAT_BRIDGE_INSTRUCTIONS = `Kamu adalah music director, keyboardist, dan arranger band profesional.
Di bawah ini HANYA terdapat data timeline harmonik murni (BPM, tangga nada, birama, dan daftar chord ber-timestamp) — TANPA lirik dan TANPA judul lagu.

Tugasmu:
1. Bersihkan noise deteksi audio agar progresi chord selaras secara harmonik dengan tangga nada lagu.
2. Bagi timeline menjadi bagian lagu logis (Intro, Verse 1, Pre-Chorus, Chorus, Verse 2, Bridge, Outro) berdasarkan pola pengulangan chord, sambil menjaga start_sec dan end_sec tetap akurat.
3. Untuk setiap bar, berikan chord (versi bersih) dan reharm_chord (versi reharmonisasi keyboard: add9, maj7, m9, sus4, slash bass).
4. Berikan saran aransemen konkret: passing_chords, voicing_substitutions, modulation_options (overtone), dan medley_transitions.
5. Balas HANYA dengan JSON valid memakai struktur: cleaned_key, harmony_notes, sections[{name, start_sec, end_sec, bars[{start_sec, end_sec, chord, reharm_chord, note}]}], arrangement_suggestions{passing_chords, voicing_substitutions, modulation_options, medley_transitions}.`;

const state = {
  backendOnline: false,
  session: null,
  savedLibrary: [],
  activeSavedEntry: null, // { id, eventName, eventDate, setlistNote }
  originalSectionsSnapshot: null,
  semitones: 0,
  targetKeyOverride: null,
  chordMode: "original",
  editMode: false,
  hasCustomEdits: false,
  editingTarget: null,
  showBarNotes: true,
  showBeatBars: true,
  showLyrics: true,
  lyricsEditorOpen: false,
  autoScroll: true,
  videoVisible: false,
  clipStopAtSec: null, // auto-pause timestamp for Intro/Verse quick audio recall
  activeClipId: null, // "intro15" | "intro30" | "verse20" | null
  pendingAutoPlayClip: null, // { startSec, durationSec, label, clipId }
  activeBarKey: null,
  activeSectionIndex: -1,
  pollTimer: null,
  playheadTimer: null,
  ytPlayer: null,
  ytApiReady: false,
  pendingVideoId: null,
};

// DOM References
const els = {
  envBadge: document.getElementById("env-badge"),
  analyzeForm: document.getElementById("analyze-form"),
  ytUrlInput: document.getElementById("yt-url-input"),
  useCacheCheckbox: document.getElementById("use-cache-checkbox"),
  analyzeBtn: document.getElementById("analyze-btn"),
  loadSampleBtn: document.getElementById("load-sample-btn"),
  openSaveDialogBtn: document.getElementById("open-save-dialog-btn"),
  exportPdfBtn: document.getElementById("export-pdf-btn"),
  copySheetBtn: document.getElementById("copy-sheet-btn"),
  printSheetBtn: document.getElementById("print-sheet-btn"),
  noticesStack: document.getElementById("notices-stack"),
  progressPanel: document.getElementById("progress-panel"),
  progressFill: document.getElementById("progress-fill"),
  progressMessage: document.getElementById("progress-message"),
  progressPercent: document.getElementById("progress-percent"),
  songTitle: document.getElementById("song-title"),
  songSubline: document.getElementById("song-subline"),
  transposeDownBtn: document.getElementById("transpose-down-btn"),
  transposeUpBtn: document.getElementById("transpose-up-btn"),
  transposeResetBtn: document.getElementById("transpose-reset-btn"),
  semitoneReadout: document.getElementById("semitone-readout"),
  targetKeySelect: document.getElementById("target-key-select"),
  kpiOrigKey: document.getElementById("kpi-orig-key"),
  kpiActiveKey: document.getElementById("kpi-active-key"),
  kpiBpm: document.getElementById("kpi-bpm"),
  kpiMeter: document.getElementById("kpi-meter"),
  kpiLiveChord: document.getElementById("kpi-live-chord"),
  playerTimeReadout: document.getElementById("player-time-readout"),
  toggleVideoModeBtn: document.getElementById("toggle-video-mode-btn"),
  audioStatusText: document.getElementById("audio-status-text"),
  audioClipBadge: document.getElementById("audio-clip-badge"),
  audioScrubber: document.getElementById("audio-scrubber"),
  audioScrubberFill: document.getElementById("audio-scrubber-fill"),
  clipIntro15Btn: document.getElementById("clip-intro-15-btn"),
  clipIntro30Btn: document.getElementById("clip-intro-30-btn"),
  clipVerseBtn: document.getElementById("clip-verse-btn"),
  clipStopBtn: document.getElementById("clip-stop-btn"),
  playerViewport: document.getElementById("player-viewport"),
  playerEmptyState: document.getElementById("player-empty-state"),
  playerBackBtn: document.getElementById("player-back-btn"),
  playerPlayBtn: document.getElementById("player-play-btn"),
  playerFwdBtn: document.getElementById("player-fwd-btn"),
  autoscrollCheckbox: document.getElementById("autoscroll-checkbox"),
  sectionCountMeta: document.getElementById("section-count-meta"),
  sectionJumpList: document.getElementById("section-jump-list"),
  aiModePill: document.getElementById("ai-mode-pill"),
  harmonyNotesText: document.getElementById("harmony-notes-text"),
  modeOriginalBtn: document.getElementById("mode-original-btn"),
  modeReharmBtn: document.getElementById("mode-reharm-btn"),
  toggleEditModeBtn: document.getElementById("toggle-edit-mode-btn"),
  openAddSectionBtn: document.getElementById("open-add-section-btn"),
  addSectionForm: document.getElementById("add-section-form"),
  newSectionPreset: document.getElementById("new-section-preset"),
  newSectionName: document.getElementById("new-section-name"),
  newSectionRepeat: document.getElementById("new-section-repeat"),
  cancelAddSectionBtn: document.getElementById("cancel-add-section-btn"),
  songRoadmapBar: document.getElementById("song-roadmap-bar"),
  songRoadmapItems: document.getElementById("song-roadmap-items"),
  resetEditsBtn: document.getElementById("reset-edits-btn"),
  showBarNotesCheckbox: document.getElementById("show-bar-notes-checkbox"),
  chordSectionsContainer: document.getElementById("chord-sections-container"),
  arrangementSection: document.getElementById("arrangement-section"),
  countPassing: document.getElementById("count-passing"),
  countVoicing: document.getElementById("count-voicing"),
  countModulation: document.getElementById("count-modulation"),
  countMedley: document.getElementById("count-medley"),
  listPassingChords: document.getElementById("list-passing-chords"),
  listVoicingSubs: document.getElementById("list-voicing-subs"),
  listModulation: document.getElementById("list-modulation"),
  listMedley: document.getElementById("list-medley"),
  naKeypad: document.getElementById("na-keypad"),
  leadModeOriginalBtn: document.getElementById("lead-mode-original-btn"),
  leadModeReharmBtn: document.getElementById("lead-mode-reharm-btn"),
  leadModePill: document.getElementById("lead-mode-pill"),
  toggleLyricsVisibilityBtn: document.getElementById("toggle-lyrics-visibility-btn"),
  lyricsSearchForm: document.getElementById("lyrics-search-form"),
  lyricsSearchInput: document.getElementById("lyrics-search-input"),
  fetchLyricsBtn: document.getElementById("fetch-lyrics-btn"),
  missingLyricsHelper: document.getElementById("missing-lyrics-helper"),
  missingLyricsTitle: document.getElementById("missing-lyrics-title"),
  openYtDescLink: document.getElementById("open-yt-desc-link"),
  pasteClipboardLyricsBtn: document.getElementById("paste-clipboard-lyrics-btn"),
  quickPasteLyricsInput: document.getElementById("quick-paste-lyrics-input"),
  applyQuickLyricsBtn: document.getElementById("apply-quick-lyrics-btn"),
  toggleLyricsEditorBtn: document.getElementById("toggle-lyrics-editor-btn"),
  showBeatsCheckbox: document.getElementById("show-beats-checkbox"),
  leadRepeatItems: document.getElementById("lead-repeat-items"),
  leadAddSectionBtn: document.getElementById("lead-add-section-btn"),
  leadResetRepeatsBtn: document.getElementById("lead-reset-repeats-btn"),
  leadAddSectionForm: document.getElementById("lead-add-section-form"),
  leadSectionPreset: document.getElementById("lead-section-preset"),
  leadSectionName: document.getElementById("lead-section-name"),
  leadSectionRepeat: document.getElementById("lead-section-repeat"),
  leadCancelAddBtn: document.getElementById("lead-cancel-add-btn"),
  chordproSplitLayout: document.getElementById("chordpro-split-layout"),
  chordproEditorPanel: document.getElementById("chordpro-editor-panel"),
  quickChordStamps: document.getElementById("quick-chord-stamps"),
  chordproTextarea: document.getElementById("chordpro-textarea"),
  chordproPreview: document.getElementById("chordpro-preview"),
  chordproKeyBadge: document.getElementById("chordpro-key-badge"),
  localSaveStatus: document.getElementById("local-save-status"),
  seedChordproBtn: document.getElementById("seed-chordpro-btn"),
  clearChordproBtn: document.getElementById("clear-chordpro-btn"),
  rawCountMeta: document.getElementById("raw-count-meta"),
  rawTimelineTbody: document.getElementById("raw-timeline-tbody"),
  openBridgeBtn: document.getElementById("open-bridge-btn"),
  copyAiPromptBtn: document.getElementById("copy-ai-prompt-btn"),
  bridgePromptTextarea: document.getElementById("bridge-prompt-textarea"),
  bridgeJsonInput: document.getElementById("bridge-json-input"),
  applyAiJsonBtn: document.getElementById("apply-ai-json-btn"),
  resetBridgeBtn: document.getElementById("reset-bridge-btn"),
  bridgeStatusText: document.getElementById("bridge-status-text"),
  barEditorDialog: document.getElementById("bar-editor-dialog"),
  barEditorForm: document.getElementById("bar-editor-form"),
  barEditorContext: document.getElementById("bar-editor-context"),
  editBarChord: document.getElementById("edit-bar-chord"),
  editBarReharm: document.getElementById("edit-bar-reharm"),
  editBarNotAngka: document.getElementById("edit-bar-notangka"),
  editBarNaPreview: document.getElementById("edit-bar-na-preview"),
  editBarLyric: document.getElementById("edit-bar-lyric"),
  editBarNote: document.getElementById("edit-bar-note"),
  deleteBarBtn: document.getElementById("delete-bar-btn"),
  cancelBarDialogBtn: document.getElementById("cancel-bar-dialog-btn"),
  savedTabCount: document.getElementById("saved-tab-count"),
  savedSearchInput: document.getElementById("saved-search-input"),
  savedEventFilter: document.getElementById("saved-event-filter"),
  savedTabNewBtn: document.getElementById("saved-tab-new-btn"),
  exportSetlistPdfBtn: document.getElementById("export-setlist-pdf-btn"),
  exportLibraryBtn: document.getElementById("export-library-btn"),
  importLibraryBtn: document.getElementById("import-library-btn"),
  importLibraryFile: document.getElementById("import-library-file"),
  savedCountMeta: document.getElementById("saved-count-meta"),
  savedLibraryList: document.getElementById("saved-library-list"),
  saveEventDialog: document.getElementById("save-event-dialog"),
  saveEventForm: document.getElementById("save-event-form"),
  saveEventKeyMeta: document.getElementById("save-event-key-meta"),
  saveEventName: document.getElementById("save-event-name"),
  savedEventSuggestions: document.getElementById("saved-event-suggestions"),
  saveEventDate: document.getElementById("save-event-date"),
  saveSongTitle: document.getElementById("save-song-title"),
  saveSetlistNote: document.getElementById("save-setlist-note"),
  saveAsCopyRow: document.getElementById("save-as-copy-row"),
  saveAsCopyCheckbox: document.getElementById("save-as-copy-checkbox"),
  cancelSaveDialogBtn: document.getElementById("cancel-save-dialog-btn"),
  printSheet: document.getElementById("print-sheet"),
  toast: document.getElementById("toast"),
};

/* ---------- Utilities ---------- */

function formatTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/** Extract an 11-character YouTube video ID from common URL formats purely in JS. */
function extractYouTubeVideoId(url) {
  if (!url || typeof url !== "string") return null;
  const trimmed = url.trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    if (host === "youtu.be") {
      const id = parsed.pathname.replace(/^\//, "").split("/")[0];
      return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (
      host === "youtube.com" ||
      host === "m.youtube.com" ||
      host === "music.youtube.com" ||
      host === "youtube-nocookie.com"
    ) {
      const v = parsed.searchParams.get("v");
      if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v;
      const parts = parsed.pathname.split("/").filter(Boolean);
      if (parts.length >= 2 && ["embed", "shorts", "live", "v"].includes(parts[0])) {
        return /^[A-Za-z0-9_-]{11}$/.test(parts[1]) ? parts[1] : null;
      }
    }
  } catch {
    return null;
  }
  return null;
}

/** Build strict Zero-Lyrics prompt locally in browser (works on GitHub Pages without backend). */
function buildFreeChatPromptLocal(analysis) {
  const strictPayload = {
    bpm: Number(analysis?.bpm) || 80,
    detected_key: analysis?.detected_key || "C major",
    time_signature: analysis?.time_signature || "4/4",
    chord_timeline: (analysis?.chord_timeline || []).map((ev) => ({
      start_sec: round2(ev.start_sec),
      end_sec: round2(ev.end_sec),
      chord: String(ev.chord || "C"),
    })),
  };
  return `${CHAT_BRIDGE_INSTRUCTIONS}\n\nDATA HARMONIK MURNI (ZERO LYRICS):\n\`\`\`json\n${JSON.stringify(strictPayload, null, 2)}\n\`\`\``;
}

/** Validate & normalize JSON pasted from Antigravity / Claude purely in browser. */
function parseAndValidateArrangementJsonLocal(rawText, fallbackKey = "C major") {
  let text = String(rawText || "").trim();
  if (text.startsWith("```")) {
    text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  }
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    throw new Error("Teks tidak mengandung objek JSON valid.");
  }
  const parsed = JSON.parse(text.slice(start, end + 1));
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.sections) || !parsed.sections.length) {
    throw new Error("JSON harus memiliki array 'sections' yang tidak kosong.");
  }

  const normalizedSections = parsed.sections
    .map((sec, idx) => {
      const bars = (sec.bars || []).map((b) => ({
        start_sec: round2(b.start_sec),
        end_sec: round2(b.end_sec),
        chord: String(b.chord || "N.C.").trim(),
        reharm_chord: String(b.reharm_chord || b.chord || "N.C.").trim(),
        note: String(b.note || "").trim(),
        not_angka: String(b.not_angka || "").trim(),
      }));
      if (!bars.length) return null;
      return {
        name: String(sec.name || `Bagian ${idx + 1}`).trim(),
        repeat: Math.max(1, Math.min(8, Number(sec.repeat) || 1)),
        start_sec: round2(sec.start_sec ?? bars[0].start_sec),
        end_sec: round2(sec.end_sec ?? bars[bars.length - 1].end_sec),
        bars,
      };
    })
    .filter(Boolean);

  if (!normalizedSections.length) {
    throw new Error("Tidak ada bar chord yang valid di dalam 'sections'.");
  }

  const sug = parsed.arrangement_suggestions || {};
  return {
    ai_mode: "antigravity_claude_chat",
    ai_notice: null,
    cleaned_key: String(parsed.cleaned_key || fallbackKey).trim(),
    harmony_notes: String(parsed.harmony_notes || "").trim(),
    sections: normalizedSections,
    arrangement_suggestions: {
      passing_chords: Array.isArray(sug.passing_chords) ? sug.passing_chords : [],
      voicing_substitutions: Array.isArray(sug.voicing_substitutions) ? sug.voicing_substitutions : [],
      modulation_options: Array.isArray(sug.modulation_options) ? sug.modulation_options : [],
      medley_transitions: Array.isArray(sug.medley_transitions) ? sug.medley_transitions : [],
    },
  };
}

/** Built-in standalone sample session so GitHub Pages loads instantaneously without FastAPI. */
function buildStandaloneSampleSession() {
  const sampleTimeline = [
    { start_sec: 0.0, end_sec: 3.2, chord: "G", bar: 1, beat: 1, confidence: 0.91 },
    { start_sec: 3.2, end_sec: 6.4, chord: "D/F#", bar: 2, beat: 1, confidence: 0.87 },
    { start_sec: 6.4, end_sec: 9.6, chord: "Em7", bar: 3, beat: 1, confidence: 0.92 },
    { start_sec: 9.6, end_sec: 12.8, chord: "C", bar: 4, beat: 1, confidence: 0.90 },
    { start_sec: 12.8, end_sec: 16.0, chord: "G", bar: 5, beat: 1, confidence: 0.93 },
    { start_sec: 16.0, end_sec: 19.2, chord: "D/F#", bar: 6, beat: 1, confidence: 0.88 },
    { start_sec: 19.2, end_sec: 22.4, chord: "Em7", bar: 7, beat: 1, confidence: 0.90 },
    { start_sec: 22.4, end_sec: 25.6, chord: "C", bar: 8, beat: 1, confidence: 0.89 },
    { start_sec: 25.6, end_sec: 28.8, chord: "Am7", bar: 9, beat: 1, confidence: 0.88 },
    { start_sec: 28.8, end_sec: 32.0, chord: "G/B", bar: 10, beat: 1, confidence: 0.86 },
    { start_sec: 32.0, end_sec: 35.2, chord: "C", bar: 11, beat: 1, confidence: 0.91 },
    { start_sec: 35.2, end_sec: 38.4, chord: "Dsus4", bar: 12, beat: 1, confidence: 0.85 },
    { start_sec: 38.4, end_sec: 41.6, chord: "G", bar: 13, beat: 1, confidence: 0.94 },
    { start_sec: 41.6, end_sec: 44.8, chord: "C", bar: 14, beat: 1, confidence: 0.91 },
    { start_sec: 44.8, end_sec: 48.0, chord: "Em7", bar: 15, beat: 1, confidence: 0.92 },
    { start_sec: 48.0, end_sec: 51.2, chord: "D", bar: 16, beat: 1, confidence: 0.90 },
    { start_sec: 51.2, end_sec: 54.4, chord: "F#m7b5", bar: 17, beat: 1, confidence: 0.83 },
    { start_sec: 54.4, end_sec: 57.6, chord: "B7", bar: 18, beat: 1, confidence: 0.85 },
    { start_sec: 57.6, end_sec: 60.8, chord: "Em7", bar: 19, beat: 1, confidence: 0.91 },
    { start_sec: 60.8, end_sec: 64.0, chord: "C/D", bar: 20, beat: 1, confidence: 0.87 },
  ];
  const analysis = {
    bpm: 75.0,
    detected_key: "G major",
    time_signature: "4/4",
    duration_sec: 64.0,
    detector_backend: state.backendOnline ? "librosa-hpss-chroma" : "web-standalone",
    raw_chord_count: sampleTimeline.length,
    chord_timeline: sampleTimeline,
  };
  return {
    video: {
      video_id: "",
      title: "Contoh Sesi Latihan — Progresi Pop/Ballad (G Major, 75 BPM)",
      duration: 64.0,
      channel: "Demo Workspace",
      thumbnail: "",
      cached_audio: false,
    },
    analysis,
    arrangement: {
      ai_mode: "sample",
      ai_notice: null,
      free_chat_prompt: buildFreeChatPromptLocal(analysis),
      cleaned_key: "G major",
      harmony_notes:
        "Progresi I - V/7 - vi7 - IV stabil di G major dengan gerakan bass turun (G - F# - E) dan jembatan minor ii-V (F#m7b5 - B7) menuju Em7.",
      sections: [
        {
          name: "Intro",
          repeat: 1,
          start_sec: 0.0,
          end_sec: 12.8,
          bars: [
            { start_sec: 0.0, end_sec: 3.2, chord: "G", reharm_chord: "Gadd9", note: "Pad hangat + arpeggio", not_angka: "0 3 4/ 5" },
            { start_sec: 3.2, end_sec: 6.4, chord: "D/F#", reharm_chord: "Dadd9/F#", note: "Bass F# melangkah turun", not_angka: "5 4 3 2" },
            { start_sec: 6.4, end_sec: 9.6, chord: "Em7", reharm_chord: "Em9", note: "", not_angka: "1 7, 6, 7\\" },
            { start_sec: 9.6, end_sec: 12.8, chord: "C", reharm_chord: "Cmaj9", note: "", not_angka: "1 . . 0" },
          ],
        },
        {
          name: "Verse 1",
          repeat: 2,
          start_sec: 12.8,
          end_sec: 25.6,
          bars: [
            { start_sec: 12.8, end_sec: 16.0, chord: "G", reharm_chord: "Gadd9", note: "Electric piano lembut", not_angka: "0 3 4/ 5", lyric: "Saat ku melang-" },
            { start_sec: 16.0, end_sec: 19.2, chord: "D/F#", reharm_chord: "D/F#", note: "", not_angka: "5 4 3 2", lyric: "kah di da-" },
            { start_sec: 19.2, end_sec: 22.4, chord: "Em7", reharm_chord: "Em7", note: "", not_angka: "1 7, 6, 7\\", lyric: "lam terang-Mu" },
            { start_sec: 22.4, end_sec: 25.6, chord: "C", reharm_chord: "Cmaj7", note: "", not_angka: "1 . . 0", lyric: "se-la-lu" },
          ],
        },
        {
          name: "Pre-Chorus",
          repeat: 1,
          start_sec: 25.6,
          end_sec: 38.4,
          bars: [
            { start_sec: 25.6, end_sec: 28.8, chord: "Am7", reharm_chord: "Am9", note: "Mulai naik dinamika", not_angka: "" },
            { start_sec: 28.8, end_sec: 32.0, chord: "G/B", reharm_chord: "Gadd9/B", note: "Bass naik A -> B -> C", not_angka: "" },
            { start_sec: 32.0, end_sec: 35.2, chord: "C", reharm_chord: "Cmaj7", note: "", not_angka: "" },
            { start_sec: 35.2, end_sec: 38.4, chord: "Dsus4", reharm_chord: "C/D", note: "Tahan 1 bar sebelum Chorus", not_angka: "" },
          ],
        },
        {
          name: "Chorus",
          repeat: 2,
          start_sec: 38.4,
          end_sec: 51.2,
          bars: [
            { start_sec: 38.4, end_sec: 41.6, chord: "G", reharm_chord: "Gadd9", note: "Full band masuk", not_angka: "" },
            { start_sec: 41.6, end_sec: 44.8, chord: "C", reharm_chord: "Cmaj7", note: "", not_angka: "" },
            { start_sec: 44.8, end_sec: 48.0, chord: "Em7", reharm_chord: "Em9", note: "", not_angka: "" },
            { start_sec: 48.0, end_sec: 51.2, chord: "D", reharm_chord: "Dsus4", note: "", not_angka: "" },
          ],
        },
        {
          name: "Bridge",
          repeat: 1,
          start_sec: 51.2,
          end_sec: 64.0,
          bars: [
            { start_sec: 51.2, end_sec: 54.4, chord: "F#m7b5", reharm_chord: "F#m7b5", note: "Secondary ii-V menuju vi", not_angka: "" },
            { start_sec: 54.4, end_sec: 57.6, chord: "B7", reharm_chord: "B7b9", note: "Tensi dominan kuat", not_angka: "" },
            { start_sec: 57.6, end_sec: 60.8, chord: "Em7", reharm_chord: "Em9", note: "", not_angka: "" },
            { start_sec: 60.8, end_sec: 64.0, chord: "C/D", reharm_chord: "D11", note: "Siap modulasi / balik Chorus", not_angka: "" },
          ],
        },
      ],
      arrangement_suggestions: {
        passing_chords: [
          {
            location: "Chorus bar 1 -> bar 2 (G -> C)",
            original_transition: "G -> C",
            suggested_passing: "G -> G7/B -> Cmaj7",
            explanation: "Tambahkan G7/B pada ketukan ke-4 bar pertama untuk tarikan bass B menuju C.",
          },
          {
            location: "Pre-Chorus bar 3 -> bar 4 (C -> Dsus4)",
            original_transition: "C -> Dsus4",
            suggested_passing: "C -> C#dim7 -> Dsus4",
            explanation: "C#dim7 sebagai chromatic passing chord memberi efek lift gospel/pop menjelang Chorus.",
          },
        ],
        voicing_substitutions: [
          {
            original: "G",
            suggested: "Gadd9",
            keyboard_voicing: "LH: G-D | RH: A-B-D-G",
            context: "Memberi ruang akustik bersih saat piano mengiringi vokal utama.",
          },
          {
            original: "C",
            suggested: "Cmaj9",
            keyboard_voicing: "LH: C-G | RH: B-D-E-G",
            context: "Lebih modern dan lembut dibanding triad C polos di posisi akar.",
          },
          {
            original: "Dsus4",
            suggested: "C/D",
            keyboard_voicing: "LH: D-A | RH: C-E-G",
            context: "Slash chord IV/V menciptakan nuansa D11 yang menggantung halus menuju G.",
          },
        ],
        modulation_options: [
          {
            target_key: "A major",
            semitone_shift: 2,
            pivot_progression: "C/D -> D/E -> E7sus4 -> Aadd9",
            placement_tip: "Paling efektif setelah Bridge bar terakhir sebelum masuk Chorus klimaks.",
          },
          {
            target_key: "Ab major",
            semitone_shift: 1,
            pivot_progression: "C/D -> Db/Eb -> Eb7sus4 -> Abadd9",
            placement_tip: "Overtone setengah nada (+1) terasa dramatis namun tetap nyaman di rentang vokal tinggi.",
          },
        ],
        medley_transitions: [
          {
            target_feel: "Medley ke lagu ballad di D major (V)",
            bridge_progression: "Em7 -> Cmaj7 -> G/B -> A7sus4 -> D",
            target_key_suggestion: "D major",
            tip: "Gunakan G/B lalu A7sus4 sebagai pivot ii-V di kunci tujuan D major.",
          },
          {
            target_feel: "Medley ke lagu upbeat di G major",
            bridge_progression: "C -> D/F# -> Em7 -> C/D (drum build 2 bar)",
            target_key_suggestion: "G major",
            tip: "Kunci bass di nada D pada 2 bar terakhir sambil hi-hat mengantar tempo baru.",
          },
        ],
      },
    },
    warnings: [],
    privacy_audit: {
      lyrics_sent_to_ai: false,
      ai_payload_fields: ["bpm", "detected_key", "time_signature", "chord_timeline"],
    },
  };
}

/** Open any YouTube URL directly in standalone web mode (GitHub Pages) without needing FastAPI. */
async function loadYouTubeStandalone(url) {
  const videoId = extractYouTubeVideoId(url);
  if (!videoId) {
    renderNotices([
      {
        error: true,
        text: "URL YouTube tidak valid. Gunakan format https://www.youtube.com/watch?v=... atau https://youtu.be/...",
      },
    ]);
    return;
  }

  let title = `Lagu YouTube (${videoId})`;
  let channel = "YouTube";
  try {
    const oRes = await fetch(
      `https://noembed.com/embed?url=https://www.youtube.com/watch?v=${videoId}`
    );
    if (oRes.ok) {
      const meta = await oRes.json();
      if (meta.title) title = meta.title;
      if (meta.author_name) channel = meta.author_name;
    }
  } catch {
    // Fallback title is fine if offline or blocked
  }

  const starterTimeline = [
    { start_sec: 0.0, end_sec: 4.0, chord: "C", bar: 1, beat: 1, confidence: 1.0 },
    { start_sec: 4.0, end_sec: 8.0, chord: "G/B", bar: 2, beat: 1, confidence: 1.0 },
    { start_sec: 8.0, end_sec: 12.0, chord: "Am7", bar: 3, beat: 1, confidence: 1.0 },
    { start_sec: 12.0, end_sec: 16.0, chord: "F", bar: 4, beat: 1, confidence: 1.0 },
  ];
  const analysis = {
    bpm: 80.0,
    detected_key: "C major",
    time_signature: "4/4",
    duration_sec: 180.0,
    detector_backend: "web-standalone",
    raw_chord_count: starterTimeline.length,
    chord_timeline: starterTimeline,
  };

  const session = {
    video: {
      video_id: videoId,
      title,
      duration: 180.0,
      channel,
      thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      cached_audio: false,
    },
    analysis,
    arrangement: {
      ai_mode: "web_standalone",
      ai_notice:
        "Mode Web Mandiri (GitHub Pages): Video YouTube langsung dimuat. Anda bisa langsung edit chord, atur pengulangan Verse/Chorus, transpose, tulis lirik & not angka, atau tempel JSON dari Antigravity/Claude. Untuk ekstraksi chord otomatis dari audio, jalankan server lokal start.ps1 di laptop.",
      free_chat_prompt: buildFreeChatPromptLocal(analysis),
      cleaned_key: "C major",
      harmony_notes:
        "Ruang kerja siap digunakan di browser. Aktifkan 'Edit Chord & Struktur' untuk menyesuaikan chord atau gunakan Bridge Antigravity / Claude (Gratis).",
      sections: [
        {
          name: "Intro",
          repeat: 1,
          start_sec: 0.0,
          end_sec: 16.0,
          bars: [
            { start_sec: 0.0, end_sec: 4.0, chord: "C", reharm_chord: "Cadd9", note: "", not_angka: "" },
            { start_sec: 4.0, end_sec: 8.0, chord: "G/B", reharm_chord: "G/B", note: "", not_angka: "" },
            { start_sec: 8.0, end_sec: 12.0, chord: "Am7", reharm_chord: "Am9", note: "", not_angka: "" },
            { start_sec: 12.0, end_sec: 16.0, chord: "F", reharm_chord: "Fmaj7", note: "", not_angka: "" },
          ],
        },
        {
          name: "Verse 1",
          repeat: 2,
          start_sec: 16.0,
          end_sec: 32.0,
          bars: [
            { start_sec: 16.0, end_sec: 20.0, chord: "C", reharm_chord: "Cadd9", note: "", not_angka: "" },
            { start_sec: 20.0, end_sec: 24.0, chord: "G/B", reharm_chord: "G/B", note: "", not_angka: "" },
            { start_sec: 24.0, end_sec: 28.0, chord: "Am7", reharm_chord: "Am9", note: "", not_angka: "" },
            { start_sec: 28.0, end_sec: 32.0, chord: "F", reharm_chord: "Fmaj7", note: "", not_angka: "" },
          ],
        },
        {
          name: "Chorus",
          repeat: 2,
          start_sec: 32.0,
          end_sec: 48.0,
          bars: [
            { start_sec: 32.0, end_sec: 36.0, chord: "F", reharm_chord: "Fmaj7", note: "", not_angka: "" },
            { start_sec: 36.0, end_sec: 40.0, chord: "G", reharm_chord: "F/G", note: "", not_angka: "" },
            { start_sec: 40.0, end_sec: 44.0, chord: "Em7", reharm_chord: "Em9", note: "", not_angka: "" },
            { start_sec: 44.0, end_sec: 48.0, chord: "Am7", reharm_chord: "Am9", note: "", not_angka: "" },
          ],
        },
      ],
      arrangement_suggestions: {
        passing_chords: [
          {
            location: "Transisi I -> vi",
            original_transition: "C -> Am7",
            suggested_passing: "C -> G/B -> Am7",
            explanation: "Bass turun melangkah C -> B -> A memperhalus perpindahan ke vi.",
          },
        ],
        voicing_substitutions: [
          {
            original: "C",
            suggested: "Cadd9",
            keyboard_voicing: "LH: C-G | RH: D-E-G",
            context: "Voicing piano modern untuk mengiringi vokal.",
          },
        ],
        modulation_options: [
          {
            target_key: "D major",
            semitone_shift: 2,
            pivot_progression: "G/A -> A7sus4 -> Dadd9",
            placement_tip: "Overtone +2 semitone untuk Chorus klimaks.",
          },
        ],
        medley_transitions: [
          {
            target_feel: "Medley ke lagu bertempo sama",
            bridge_progression: "Dm7 -> C/E -> F -> F/G",
            target_key_suggestion: "C major atau G major",
            tip: "Tahan bass V selama 2 bar sebelum masuk lagu berikutnya.",
          },
        ],
      },
    },
    warnings: [],
    privacy_audit: {
      lyrics_sent_to_ai: false,
      ai_payload_fields: ["bpm", "detected_key", "time_signature", "chord_timeline"],
    },
  };

  loadSession(session);
  showToast("Video YouTube dimuat di Mode Web Mandiri.");
}

let toastTimer = null;
function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, 2600);
}

function getSourceKey() {
  if (!state.session) return "C major";
  return (
    state.session.arrangement?.cleaned_key ||
    state.session.analysis?.detected_key ||
    "C major"
  );
}

function getActiveKey() {
  if (state.targetKeyOverride) return state.targetKeyOverride;
  return transposeKey(getSourceKey(), state.semitones);
}

function txChord(chord) {
  return transposeChord(chord, state.semitones, { targetKey: getActiveKey() });
}

function txToSourceKey(chordInActiveKey) {
  if (!chordInActiveKey) return "";
  if (state.semitones === 0) return chordInActiveKey.trim();
  return transposeChord(chordInActiveKey.trim(), -state.semitones, {
    targetKey: getSourceKey(),
  });
}

function txProg(text) {
  return transposeProgressionText(text, state.semitones, { targetKey: getActiveKey() });
}

function getVideoStorageId() {
  return state.session?.video?.video_id || "sample_workspace";
}

function getStorageKey() {
  return `${STORAGE_PREFIX}${getVideoStorageId()}`;
}

function getArrangementStorageKey() {
  return `${ARRANGEMENT_STORAGE_PREFIX}${getVideoStorageId()}`;
}

function getCustomSectionsStorageKey() {
  return `${CUSTOM_SECTIONS_STORAGE_PREFIX}${getVideoStorageId()}`;
}

function switchTab(target) {
  document.querySelectorAll(".tab-btn").forEach((b) => {
    const active = b.dataset.tab === target;
    b.classList.toggle("is-active", active);
    b.setAttribute("aria-selected", String(active));
  });
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    const active = panel.id === `tab-panel-${target}`;
    panel.hidden = !active;
    panel.classList.toggle("is-active", active);
  });
}

function ensureSectionDefaults(sections) {
  return (sections || []).map((sec) => ({
    ...sec,
    repeat: Math.max(1, Math.min(8, Number(sec.repeat) || 1)),
    bars: (sec.bars || []).map((b) => ({
      start_sec: Number(b.start_sec) || 0,
      end_sec: Number(b.end_sec) || 0,
      chord: b.chord || "C",
      reharm_chord: b.reharm_chord || b.chord || "C",
      note: b.note || "",
      not_angka: b.not_angka || "",
      lyric: b.lyric || "",
    })),
  }));
}

function saveCustomSections() {
  if (!state.session) return;
  state.hasCustomEdits = true;
  els.resetEditsBtn.hidden = false;
  if (els.leadResetRepeatsBtn) els.leadResetRepeatsBtn.hidden = false;
  try {
    localStorage.setItem(
      getCustomSectionsStorageKey(),
      JSON.stringify(state.session.arrangement.sections)
    );
  } catch {
    // Ignore storage quota errors
  }
}

function restoreCustomSections() {
  if (!state.session) return;
  state.hasCustomEdits = false;
  try {
    const saved = localStorage.getItem(getCustomSectionsStorageKey());
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) {
        state.session.arrangement.sections = ensureSectionDefaults(parsed);
        state.hasCustomEdits = true;
      }
    }
  } catch {
    // Ignore malformed saved state
  }
  els.resetEditsBtn.hidden = !state.hasCustomEdits;
  if (els.leadResetRepeatsBtn) els.leadResetRepeatsBtn.hidden = !state.hasCustomEdits;
}

/** Map a source-key chord to its reharmonized voicing using section bars or tasteful keyboard rules. */
function getReharmonizedSourceChord(baseChord, session = state.session) {
  if (!baseChord || baseChord === "N.C.") return baseChord;
  const sections = session?.arrangement?.sections || [];
  for (const sec of sections) {
    for (const bar of sec.bars || []) {
      if (bar.chord === baseChord && bar.reharm_chord && bar.reharm_chord !== baseChord) {
        return bar.reharm_chord;
      }
    }
  }
  if (baseChord.includes("/")) return baseChord;
  if (/(maj7|maj9|add9|sus|dim|7|9|11|13)/.test(baseChord)) return baseChord;
  if (baseChord.endsWith("m")) return `${baseChord}7`;
  return `${baseChord}add9`;
}

function setChordMode(mode) {
  state.chordMode = mode === "reharm" ? "reharm" : "original";
  const isReharm = state.chordMode === "reharm";
  els.modeOriginalBtn?.classList.toggle("is-active", !isReharm);
  els.modeReharmBtn?.classList.toggle("is-active", isReharm);
  els.leadModeOriginalBtn?.classList.toggle("is-active", !isReharm);
  els.leadModeReharmBtn?.classList.toggle("is-active", isReharm);
  if (els.leadModePill) {
    els.leadModePill.textContent = isReharm ? "Reharmonisasi" : "Asli";
    els.leadModePill.className = isReharm
      ? "status-pill status-positive"
      : "status-pill status-neutral";
  }
  renderChordGrid();
  renderQuickChordStamps();
  renderChordProPreview();
}

/* ---------- Hydrate Not Angka Keypad Buttons with Crisp SVG Slashes ---------- */

function hydrateNotAngkaKeypad() {
  if (!els.naKeypad) return;
  els.naKeypad.querySelectorAll(".na-key-render").forEach((btn) => {
    const notation = btn.dataset.na;
    if (notation) {
      btn.innerHTML = renderNotAngkaHtml(notation);
    }
  });
}

function insertAtCursor(textarea, text) {
  if (!textarea) return;
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? textarea.value.length;
  const before = textarea.value.slice(0, start);
  const after = textarea.value.slice(end);
  textarea.value = before + text + after;
  const newPos = text === "[]" ? start + 1 : start + text.length;
  textarea.focus();
  textarea.setSelectionRange(newPos, newPos);
  saveLocalChordPro();
  renderChordProPreview();
}

/* ---------- Notices ---------- */

function renderNotices(items = []) {
  els.noticesStack.innerHTML = "";
  const valid = items.filter((item) => item && item.text);
  if (!valid.length) {
    els.noticesStack.hidden = true;
    return;
  }
  els.noticesStack.hidden = false;
  for (const item of valid) {
    const div = document.createElement("div");
    div.className = `notice-bar${item.error ? " is-error" : ""}`;
    div.textContent = item.text;
    els.noticesStack.appendChild(div);
  }
}

/* ---------- Health Check (Hybrid Local Backend vs GitHub Pages Standalone) ---------- */

async function checkBackendHealth() {
  if (API_BASE === null) {
    state.backendOnline = false;
    els.envBadge.textContent = "Web Mandiri · Gratis (Antigravity / Claude)";
    els.analyzeBtn.textContent = "Muat Video";
    return;
  }

  try {
    const res = await fetch(`${API_BASE}/api/health`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.backendOnline = true;
    const env = data.environment || {};
    const aiText = data.claude_api_configured
      ? "Claude API"
      : "Gratis · Antigravity / Claude";
    els.envBadge.textContent = `${data.detector_backend || "librosa"} · ${aiText}`;
    els.analyzeBtn.textContent = "Analisis";

    if (env.ffmpeg_warning) {
      renderNotices([{ text: env.ffmpeg_warning }]);
    }
  } catch {
    state.backendOnline = false;
    els.envBadge.textContent = "Web Mandiri · Gratis (Antigravity / Claude)";
    els.analyzeBtn.textContent = "Muat Video";
  }
}

/* ---------- YouTube IFrame Player API ---------- */

function loadYouTubeIframeAPI() {
  if (window.YT && window.YT.Player) {
    state.ytApiReady = true;
    return;
  }
  const tag = document.createElement("script");
  tag.src = "https://www.youtube.com/iframe_api";
  document.head.appendChild(tag);

  window.onYouTubeIframeAPIReady = () => {
    state.ytApiReady = true;
    if (state.pendingVideoId) {
      mountYouTubePlayer(state.pendingVideoId);
      state.pendingVideoId = null;
    }
  };
}

function setAudioControlsEnabled(enabled) {
  els.playerBackBtn.disabled = !enabled;
  els.playerPlayBtn.disabled = !enabled;
  els.playerFwdBtn.disabled = !enabled;
  els.clipIntro15Btn.disabled = !enabled;
  els.clipIntro30Btn.disabled = !enabled;
  els.clipVerseBtn.disabled = !enabled;
  els.clipStopBtn.disabled = !enabled;
}

function clearActiveClipState() {
  state.clipStopAtSec = null;
  state.activeClipId = null;
  els.audioClipBadge.hidden = true;
  [els.clipIntro15Btn, els.clipIntro30Btn, els.clipVerseBtn].forEach((b) =>
    b?.classList.remove("is-clip-active")
  );
}

function getFirstVerseStartSec() {
  const sections = state.session?.arrangement?.sections || [];
  const verse = sections.find((s) => /verse|bait/i.test(s.name || ""));
  if (verse && Number.isFinite(Number(verse.start_sec))) {
    return Math.max(0, Number(verse.start_sec));
  }
  return sections.length > 1 ? Number(sections[1].start_sec) || 12 : 12;
}

function playAudioClip(startSec, durationSec, label, clipId = null) {
  const start = Math.max(0, Number(startSec) || 0);
  const dur = Math.max(5, Number(durationSec) || 15);
  clearActiveClipState();
  state.clipStopAtSec = start + dur;
  state.activeClipId = clipId;

  if (clipId === "intro15") els.clipIntro15Btn.classList.add("is-clip-active");
  if (clipId === "intro30") els.clipIntro30Btn.classList.add("is-clip-active");
  if (clipId === "verse20") els.clipVerseBtn.classList.add("is-clip-active");

  els.audioStatusText.textContent = `Memutar ${label} (${formatTime(start)} – ${formatTime(start + dur)})`;
  els.audioClipBadge.textContent = `${dur} dtk`;
  els.audioClipBadge.hidden = false;

  if (state.ytPlayer && typeof state.ytPlayer.seekTo === "function") {
    state.ytPlayer.seekTo(start, true);
    if (typeof state.ytPlayer.playVideo === "function") {
      state.ytPlayer.playVideo();
    }
    syncActiveChordAtTime(start, false);
  } else {
    state.pendingAutoPlayClip = { startSec: start, durationSec: dur, label, clipId };
  }
}

function stopAudioPlayback() {
  clearActiveClipState();
  if (state.ytPlayer && typeof state.ytPlayer.pauseVideo === "function") {
    state.ytPlayer.pauseVideo();
  }
  els.playerPlayBtn.textContent = "Putar Penuh";
  if (state.session?.video?.video_id) {
    els.audioStatusText.textContent = "Audio dijeda. Pilih Intro / Bait untuk dengar cepat.";
  }
}

function mountYouTubePlayer(videoId) {
  clearActiveClipState();
  if (!videoId) {
    els.playerEmptyState.hidden = false;
    els.playerEmptyState.innerHTML =
      "<p>Mode contoh aktif. Tempel URL YouTube di bilah atas untuk memutar audio &amp; menyinkronkan lagu asli.</p>";
    els.audioStatusText.textContent =
      "Tempel URL YouTube di atas untuk dengar cepat Intro & Bait (audio saja).";
    els.audioScrubberFill.style.width = "0%";
    setAudioControlsEnabled(false);
    return;
  }
  els.playerEmptyState.hidden = true;
  els.audioStatusText.textContent =
    "Mode audio siap. Klik Intro 15 dtk, Intro + Bait 30 dtk, atau Bait 1.";
  setAudioControlsEnabled(true);

  if (!state.ytApiReady || !window.YT || !window.YT.Player) {
    state.pendingVideoId = videoId;
    return;
  }

  if (state.ytPlayer && typeof state.ytPlayer.cueVideoById === "function") {
    if (state.pendingAutoPlayClip) {
      const clip = state.pendingAutoPlayClip;
      state.pendingAutoPlayClip = null;
      state.ytPlayer.loadVideoById({ videoId, startSeconds: clip.startSec });
      playAudioClip(clip.startSec, clip.durationSec, clip.label, clip.clipId);
    } else {
      state.ytPlayer.cueVideoById(videoId);
    }
    return;
  }

  state.ytPlayer = new window.YT.Player("yt-player-mount", {
    videoId,
    playerVars: {
      rel: 0,
      modestbranding: 1,
      playsinline: 1,
    },
    events: {
      onReady: () => {
        startPlayheadSync();
        if (state.pendingAutoPlayClip) {
          const clip = state.pendingAutoPlayClip;
          state.pendingAutoPlayClip = null;
          playAudioClip(clip.startSec, clip.durationSec, clip.label, clip.clipId);
        }
      },
      onStateChange: (event) => {
        const playing = event.data === window.YT.PlayerState.PLAYING;
        els.playerPlayBtn.textContent = playing ? "Jeda" : "Putar Penuh";
        if (!playing && event.data === window.YT.PlayerState.ENDED) {
          clearActiveClipState();
          els.audioStatusText.textContent = "Pemutaran selesai.";
        }
      },
    },
  });
}

function seekToTime(seconds, autoPlay = true) {
  const target = Math.max(0, Number(seconds) || 0);
  if (state.ytPlayer && typeof state.ytPlayer.seekTo === "function") {
    state.ytPlayer.seekTo(target, true);
    if (autoPlay && typeof state.ytPlayer.playVideo === "function") {
      state.ytPlayer.playVideo();
    }
  }
  syncActiveChordAtTime(target, false);
}

function startPlayheadSync() {
  if (state.playheadTimer) clearInterval(state.playheadTimer);
  state.playheadTimer = setInterval(() => {
    if (!state.ytPlayer || typeof state.ytPlayer.getCurrentTime !== "function") return;
    const current = Number(state.ytPlayer.getCurrentTime()) || 0;
    const duration =
      Number(state.ytPlayer.getDuration?.()) ||
      Number(state.session?.video?.duration) ||
      0;
    els.playerTimeReadout.textContent = `${formatTime(current)} / ${formatTime(duration)}`;

    const pct = duration > 0 ? Math.min(100, Math.max(0, (current / duration) * 100)) : 0;
    els.audioScrubberFill.style.width = `${pct.toFixed(1)}%`;
    els.audioScrubber.setAttribute("aria-valuenow", String(Math.round(pct)));

    // Auto-pause when quick Intro/Verse recall clip finishes
    if (state.clipStopAtSec !== null) {
      const remaining = Math.ceil(state.clipStopAtSec - current);
      if (remaining <= 0) {
        if (typeof state.ytPlayer.pauseVideo === "function") {
          state.ytPlayer.pauseVideo();
        }
        clearActiveClipState();
        els.audioStatusText.textContent = "Pratinjau selesai. Klik ulang atau Putar Penuh.";
      } else {
        els.audioClipBadge.textContent = `-${remaining} dtk`;
      }
    }

    syncActiveChordAtTime(current, state.autoScroll);
  }, 150);
}

function syncActiveChordAtTime(currentSec, shouldScroll) {
  if (!state.session) return;
  const sections = state.session.arrangement?.sections || [];
  let foundBarKey = null;
  let foundSecIdx = -1;
  let activeChordLabel = "—";

  for (let sIdx = 0; sIdx < sections.length; sIdx++) {
    const sec = sections[sIdx];
    const bars = sec.bars || [];
    for (let bIdx = 0; bIdx < bars.length; bIdx++) {
      const bar = bars[bIdx];
      if (currentSec >= bar.start_sec && currentSec < bar.end_sec) {
        foundBarKey = `${sIdx}-${bIdx}`;
        foundSecIdx = sIdx;
        const chosen =
          state.chordMode === "reharm" && bar.reharm_chord ? bar.reharm_chord : bar.chord;
        activeChordLabel = txChord(chosen);
        break;
      }
    }
    if (foundBarKey) break;
  }

  els.kpiLiveChord.textContent = activeChordLabel;

  if (foundBarKey !== state.activeBarKey) {
    if (state.activeBarKey) {
      const prevEl = els.chordSectionsContainer.querySelector(
        `.chord-cell[data-bar-key="${state.activeBarKey}"]`
      );
      if (prevEl) prevEl.classList.remove("is-playing");
    }
    state.activeBarKey = foundBarKey;
    if (foundBarKey) {
      const nextEl = els.chordSectionsContainer.querySelector(
        `.chord-cell[data-bar-key="${foundBarKey}"]`
      );
      if (nextEl) {
        nextEl.classList.add("is-playing");
        if (shouldScroll) {
          nextEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
      }
    }
  }

  if (foundSecIdx !== state.activeSectionIndex) {
    state.activeSectionIndex = foundSecIdx;
    const jumpItems = els.sectionJumpList.querySelectorAll(".section-jump-item");
    jumpItems.forEach((btn, idx) => {
      btn.classList.toggle("is-active", idx === foundSecIdx);
    });
  }

  const rawRows = els.rawTimelineTbody.querySelectorAll("tr[data-start]");
  rawRows.forEach((row) => {
    const st = Number(row.dataset.start);
    const en = Number(row.dataset.end);
    row.classList.toggle("is-playing", currentSec >= st && currentSec < en);
  });
}

/* ---------- Progress UI ---------- */

function updateProgressUI(job) {
  els.progressPanel.hidden = false;
  const stageIdx = Number(job.stage_index) || 0;
  const pct = Math.max(0, Math.min(100, Number(job.progress) || 0));

  els.progressFill.style.width = `${pct}%`;
  els.progressPercent.textContent = `${pct}%`;
  els.progressMessage.textContent = job.message || "Memproses...";

  els.progressPanel.querySelectorAll(".progress-step").forEach((stepEl) => {
    const num = Number(stepEl.dataset.step);
    stepEl.classList.toggle("is-done", stageIdx > num);
    stepEl.classList.toggle("is-active", stageIdx === num);
  });
}

function setAnalyzingBusy(busy) {
  els.analyzeBtn.disabled = busy;
  els.loadSampleBtn.disabled = busy;
  els.ytUrlInput.disabled = busy;
  els.analyzeBtn.textContent = busy
    ? "Memproses..."
    : state.backendOnline
      ? "Analisis"
      : "Muat Video";
}

/* ---------- Analysis Job Polling (Local Backend) or Direct Load (GitHub Pages) ---------- */

async function startYoutubeAnalysis(url, useCache) {
  if (!state.backendOnline || API_BASE === null) {
    await loadYouTubeStandalone(url);
    return;
  }

  clearInterval(state.pollTimer);
  setAnalyzingBusy(true);
  renderNotices([]);
  updateProgressUI({ stage_index: 1, progress: 5, message: "Mengirim permintaan analisis..." });

  try {
    const res = await fetch(`${API_BASE}/api/analyze`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, use_cache: useCache }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || `Gagal memulai analisis (HTTP ${res.status})`);
    }

    const jobId = data.job_id;
    state.pollTimer = setInterval(async () => {
      try {
        const jRes = await fetch(`${API_BASE}/api/jobs/${jobId}`);
        const job = await jRes.json();
        if (!jRes.ok) {
          throw new Error(job.detail || "Gagal membaca status job.");
        }

        if (job.status === "completed" && job.result) {
          clearInterval(state.pollTimer);
          updateProgressUI({ stage_index: 4, progress: 100, message: "Analisis selesai." });
          setTimeout(() => {
            els.progressPanel.hidden = true;
          }, 800);
          setAnalyzingBusy(false);
          loadSession(job.result);
          showToast("Analisis chord selesai.");
        } else if (job.status === "error") {
          clearInterval(state.pollTimer);
          els.progressPanel.hidden = true;
          setAnalyzingBusy(false);
          renderNotices([{ error: true, text: job.error || job.message || "Analisis gagal." }]);
        } else {
          updateProgressUI(job);
        }
      } catch (pollErr) {
        clearInterval(state.pollTimer);
        els.progressPanel.hidden = true;
        setAnalyzingBusy(false);
        renderNotices([{ error: true, text: pollErr.message || "Koneksi polling terputus." }]);
      }
    }, 900);
  } catch (err) {
    els.progressPanel.hidden = true;
    setAnalyzingBusy(false);
    renderNotices([{ error: true, text: err.message || "Gagal memulai analisis." }]);
  }
}

async function loadSampleSession(silent = false) {
  setAnalyzingBusy(true);
  try {
    let data = null;
    if (state.backendOnline && API_BASE !== null) {
      try {
        const res = await fetch(`${API_BASE}/api/sample-session`);
        if (res.ok) {
          data = await res.json();
          if (data.arrangement?.sections?.[0]?.bars?.[0]) {
            data.arrangement.sections[0].bars[0].not_angka = "0 3 4/ 5";
            data.arrangement.sections[0].bars[1].not_angka = "5 4 3 2";
            data.arrangement.sections[0].bars[2].not_angka = "1 7, 6, 7\\";
            data.arrangement.sections[0].bars[3].not_angka = "1 . . 0";
            data.arrangement.sections[1].repeat = 2;
            data.arrangement.sections[3].repeat = 2;
          }
        }
      } catch {
        data = null;
      }
    }
    if (!data) {
      data = buildStandaloneSampleSession();
    }
    loadSession(data);
    if (!silent) {
      showToast("Sesi contoh dimuat.");
    }
  } finally {
    setAnalyzingBusy(false);
  }
}

/* ---------- Populate Target Key Dropdown ---------- */

function populateTargetKeySelect() {
  const sourceKey = getSourceKey();
  const parsed = parseKey(sourceKey);
  const mode = parsed ? parsed.mode : "major";
  const activeKey = getActiveKey();
  const activeParsed = parseKey(activeKey);

  els.targetKeySelect.innerHTML = "";
  for (const opt of KEY_OPTIONS) {
    const optionEl = document.createElement("option");
    const fullKey = `${opt.value} ${mode}`;
    optionEl.value = fullKey;
    optionEl.textContent = mode === "minor" ? `${opt.label} minor` : `${opt.label} major`;
    if (activeParsed && opt.pc === activeParsed.pc) {
      optionEl.selected = true;
    }
    els.targetKeySelect.appendChild(optionEl);
  }
}

/* ---------- Session Rendering ---------- */

function loadSession(sessionData, options = {}) {
  sessionData.arrangement.sections = ensureSectionDefaults(sessionData.arrangement?.sections);
  state.session = sessionData;
  state.originalSectionsSnapshot = deepClone(sessionData.arrangement.sections);
  state.activeSavedEntry = options.savedMeta || null;
  state.semitones = Number(options.semitones) || 0;
  state.targetKeyOverride = options.targetKeyOverride || null;
  state.chordMode = options.chordMode === "reharm" ? "reharm" : "original";
  state.activeBarKey = null;
  state.activeSectionIndex = -1;

  const { video, analysis, arrangement, warnings = [] } = sessionData;

  els.transposeDownBtn.disabled = false;
  els.transposeUpBtn.disabled = false;
  els.transposeResetBtn.disabled = false;
  els.targetKeySelect.disabled = false;
  els.openSaveDialogBtn.disabled = false;
  els.exportPdfBtn.disabled = false;
  els.copySheetBtn.disabled = false;
  els.printSheetBtn.disabled = false;

  els.modeOriginalBtn.classList.toggle("is-active", state.chordMode === "original");
  els.modeReharmBtn.classList.toggle("is-active", state.chordMode === "reharm");
  els.leadModeOriginalBtn?.classList.toggle("is-active", state.chordMode === "original");
  els.leadModeReharmBtn?.classList.toggle("is-active", state.chordMode === "reharm");
  if (els.leadModePill) {
    els.leadModePill.textContent = state.chordMode === "reharm" ? "Reharmonisasi" : "Asli";
    els.leadModePill.className =
      state.chordMode === "reharm"
        ? "status-pill status-positive"
        : "status-pill status-neutral";
  }

  updateSongHeaderBlock();

  const noticeList = warnings.map((w) => ({ text: w }));
  if (arrangement?.ai_notice) {
    noticeList.push({ text: arrangement.ai_notice });
  }
  renderNotices(noticeList);

  updateArrangementHeaderMeta();

  if (els.bridgePromptTextarea) {
    els.bridgePromptTextarea.value =
      arrangement?.free_chat_prompt || buildFreeChatPromptLocal(analysis);
  }

  if (!options.skipLocalRestore) {
    restoreSavedChatArrangement();
    restoreCustomSections();
  } else {
    state.hasCustomEdits = false;
    els.resetEditsBtn.hidden = true;
  }

  mountYouTubePlayer(video.video_id);
  els.playerTimeReadout.textContent = `00:00 / ${formatTime(video.duration)}`;

  if (typeof options.chordProText === "string") {
    els.chordproTextarea.value = options.chordProText;
    els.localSaveStatus.textContent = "Dimuat dari setlist tersimpan";
    renderChordProPreview();
  } else {
    loadLocalChordPro();
  }
  renderTransposedViews();
}

function updateSongHeaderBlock() {
  if (!state.session) return;
  const { video, analysis } = state.session;
  els.songTitle.textContent = video.title || video.video_id;
  const subParts = [];
  if (state.activeSavedEntry) {
    subParts.push(`Acara: ${state.activeSavedEntry.eventName}`);
    if (state.activeSavedEntry.eventDate) {
      subParts.push(formatIndonesianDate(state.activeSavedEntry.eventDate));
    }
    if (state.activeSavedEntry.setlistNote) {
      subParts.push(state.activeSavedEntry.setlistNote);
    }
  } else {
    if (video.channel) subParts.push(video.channel);
    if (video.duration) subParts.push(formatTime(video.duration));
  }
  subParts.push(`Detektor: ${analysis.detector_backend}`);
  if (state.backendOnline && !state.activeSavedEntry) {
    subParts.push(video.cached_audio ? "Audio: cache lokal" : "Audio: baru diekstrak");
  }
  els.songSubline.textContent = subParts.join(" · ");
}

function updateArrangementHeaderMeta() {
  const arrangement = state.session?.arrangement;
  const mode = arrangement?.ai_mode || "free_local";
  if (mode === "antigravity_claude_chat") {
    els.aiModePill.textContent = "Antigravity / Claude";
    els.aiModePill.className = "status-pill status-positive";
  } else if (mode === "claude_api") {
    els.aiModePill.textContent = "Claude API";
    els.aiModePill.className = "status-pill status-positive";
  } else if (mode === "web_standalone") {
    els.aiModePill.textContent = "Gratis · Web Mandiri";
    els.aiModePill.className = "status-pill status-positive";
  } else if (mode === "sample") {
    els.aiModePill.textContent = "Gratis · Contoh";
    els.aiModePill.className = "status-pill status-neutral";
  } else {
    els.aiModePill.textContent = "Gratis · Lokal";
    els.aiModePill.className = "status-pill status-positive";
  }
  els.harmonyNotesText.textContent =
    arrangement?.harmony_notes ||
    "Analisis harmonik selesai secara lokal tanpa mengirim teks lirik ke API eksternal.";
}

function restoreSavedChatArrangement() {
  if (!state.session) return;
  try {
    const saved = localStorage.getItem(getArrangementStorageKey());
    if (!saved) {
      if (els.bridgeJsonInput) els.bridgeJsonInput.value = "";
      if (els.bridgeStatusText) {
        els.bridgeStatusText.textContent =
          "Hasil yang diterapkan otomatis tersimpan di localStorage browser.";
      }
      return;
    }
    const parsed = JSON.parse(saved);
    if (parsed && Array.isArray(parsed.sections) && parsed.sections.length > 0) {
      const promptBackup = state.session.arrangement?.free_chat_prompt || "";
      parsed.sections = ensureSectionDefaults(parsed.sections);
      state.session.arrangement = { ...parsed, free_chat_prompt: promptBackup };
      state.originalSectionsSnapshot = deepClone(parsed.sections);
      if (els.bridgeJsonInput) {
        els.bridgeJsonInput.value = JSON.stringify(parsed, null, 2);
      }
      if (els.bridgeStatusText) {
        els.bridgeStatusText.textContent = "Aransemen Antigravity / Claude dimuat dari localStorage.";
      }
      updateArrangementHeaderMeta();
    }
  } catch {
    // Ignore malformed storage entry
  }
}

async function applyPastedAiJson() {
  if (!state.session) {
    showToast("Muat lagu atau contoh terlebih dahulu.");
    return;
  }
  const raw = (els.bridgeJsonInput?.value || "").trim();
  if (!raw) {
    showToast("Tempel JSON hasil dari Antigravity atau Claude terlebih dahulu.");
    return;
  }

  try {
    let normalized = null;
    if (state.backendOnline && API_BASE !== null) {
      try {
        const res = await fetch(`${API_BASE}/api/import-arrangement`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            raw_json: raw,
            fallback_key: getSourceKey(),
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.detail || `JSON tidak valid (HTTP ${res.status})`);
        }
        normalized = data.arrangement;
      } catch (apiErr) {
        // Fallback to pure client-side parser if network fails
        normalized = parseAndValidateArrangementJsonLocal(raw, getSourceKey());
        if (!normalized) throw apiErr;
      }
    } else {
      // 100% client-side validation on GitHub Pages
      normalized = parseAndValidateArrangementJsonLocal(raw, getSourceKey());
    }

    const promptBackup = state.session.arrangement?.free_chat_prompt || "";
    normalized.sections = ensureSectionDefaults(normalized.sections);
    state.session.arrangement = {
      ...normalized,
      free_chat_prompt: promptBackup,
    };
    state.originalSectionsSnapshot = deepClone(normalized.sections);
    state.semitones = 0;
    state.targetKeyOverride = null;
    try {
      localStorage.setItem(getArrangementStorageKey(), JSON.stringify(normalized));
      localStorage.removeItem(getCustomSectionsStorageKey());
    } catch {
      // Ignore storage quota
    }
    state.hasCustomEdits = false;
    els.resetEditsBtn.hidden = true;
    if (els.bridgeStatusText) {
      els.bridgeStatusText.textContent = "Aransemen AI berhasil diterapkan dan disimpan lokal.";
    }
    updateArrangementHeaderMeta();
    renderTransposedViews();
    switchTab("chords");
    showToast("Aransemen Antigravity / Claude diterapkan ke Chord Grid.");
  } catch (err) {
    if (els.bridgeStatusText) {
      els.bridgeStatusText.textContent = `Gagal menerapkan JSON: ${err.message}`;
    }
    showToast(`JSON gagal diproses: ${err.message}`);
  }
}

function renderTransposedViews() {
  if (!state.session) return;

  const sourceKey = getSourceKey();
  const activeKey = getActiveKey();
  const analysis = state.session.analysis;

  const sign = state.semitones > 0 ? "+" : "";
  els.semitoneReadout.textContent = `${sign}${state.semitones} st`;
  populateTargetKeySelect();

  els.kpiOrigKey.textContent = sourceKey;
  els.kpiActiveKey.textContent = activeKey;
  els.kpiBpm.textContent = `${Math.round(analysis.bpm)} BPM`;
  els.kpiMeter.textContent = analysis.time_signature || "4/4";
  els.chordproKeyBadge.textContent = `Do = ${activeKey} (${sign}${state.semitones} st)`;

  renderSongRoadmap();
  renderLeadRepeatCustomizer();
  renderSectionJumpNav();
  renderChordGrid();
  renderQuickChordStamps();
  renderArrangementSuggestions();
  renderRawTimelineTable();
  renderChordProPreview();
}

function renderLeadRepeatCustomizer() {
  if (!els.leadRepeatItems || !state.session) return;
  const sections = state.session.arrangement?.sections || [];
  els.leadRepeatItems.innerHTML = "";

  sections.forEach((sec, sIdx) => {
    if (sIdx > 0) {
      const arrow = document.createElement("span");
      arrow.className = "roadmap-arrow";
      arrow.textContent = "→";
      els.leadRepeatItems.appendChild(arrow);
    }

    const card = document.createElement("div");
    card.className = "lead-repeat-card";
    card.innerHTML = `
      <span class="lead-repeat-name">${escapeHtml(sec.name)}</span>
      <div class="repeat-stepper" title="Atur jumlah pengulangan ${escapeHtml(sec.name)}">
        <button type="button" class="repeat-btn" data-delta="-1" aria-label="Kurangi pengulangan ${escapeHtml(sec.name)}">-</button>
        <span class="repeat-count-val">${sec.repeat || 1}x</span>
        <button type="button" class="repeat-btn" data-delta="1" aria-label="Tambah pengulangan ${escapeHtml(sec.name)}">+</button>
      </div>
      ${sections.length > 1 ? `<button type="button" class="lead-repeat-remove" title="Hapus bagian ${escapeHtml(sec.name)}" aria-label="Hapus ${escapeHtml(sec.name)}">×</button>` : ""}
    `;

    card.querySelectorAll(".repeat-btn").forEach((rBtn) => {
      rBtn.addEventListener("click", () => {
        updateSectionRepeat(sIdx, Number(rBtn.dataset.delta));
      });
    });
    card.querySelector(".lead-repeat-remove")?.addEventListener("click", () => {
      deleteSection(sIdx);
    });

    els.leadRepeatItems.appendChild(card);
  });
}

function renderQuickChordStamps() {
  if (!els.quickChordStamps || !state.session) return;
  const sections = state.session.arrangement?.sections || [];
  const seen = new Set();
  const chords = [];
  for (const sec of sections) {
    for (const bar of sec.bars || []) {
      const base = state.chordMode === "reharm" && bar.reharm_chord ? bar.reharm_chord : bar.chord;
      if (!base || base === "N.C.") continue;
      if (!seen.has(base)) {
        seen.add(base);
        chords.push(base);
      }
    }
  }
  els.quickChordStamps.innerHTML = "";
  for (const baseChord of chords.slice(0, 12)) {
    const displayed = txChord(baseChord);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "chord-stamp-btn";
    btn.textContent = displayed;
    btn.title = `Sisipkan [${displayed}] tepat di posisi kursor lirik`;
    btn.addEventListener("click", () => {
      insertAtCursor(els.chordproTextarea, `[${baseChord}]`);
    });
    els.quickChordStamps.appendChild(btn);
  }
}

/* ---------- Song Roadmap Strip ---------- */

function renderSongRoadmap() {
  const sections = state.session?.arrangement?.sections || [];
  if (!sections.length) {
    els.songRoadmapBar.hidden = true;
    return;
  }
  els.songRoadmapBar.hidden = false;
  els.songRoadmapItems.innerHTML = "";

  sections.forEach((sec, idx) => {
    if (idx > 0) {
      const arrow = document.createElement("span");
      arrow.className = "roadmap-arrow";
      arrow.textContent = "→";
      els.songRoadmapItems.appendChild(arrow);
    }
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "roadmap-chip";
    chip.innerHTML = `<span>${escapeHtml(sec.name)}</span><span class="roadmap-chip-repeat">${sec.repeat || 1}x</span>`;
    chip.addEventListener("click", () => {
      const el = document.getElementById(`chord-section-${idx}`);
      if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
      if (sec.start_sec !== undefined) seekToTime(sec.start_sec, false);
    });
    els.songRoadmapItems.appendChild(chip);
  });
}

function renderSectionJumpNav() {
  const sections = state.session?.arrangement?.sections || [];
  const totalPasses = sections.reduce((acc, s) => acc + (Number(s.repeat) || 1), 0);
  els.sectionCountMeta.textContent = `${sections.length} bagian · ${totalPasses} putaran`;
  els.sectionJumpList.innerHTML = "";

  if (!sections.length) {
    els.sectionJumpList.innerHTML = `<p class="empty-copy">Belum ada bagian lagu terdeteksi.</p>`;
    return;
  }

  sections.forEach((sec, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `section-jump-item${idx === state.activeSectionIndex ? " is-active" : ""}`;
    btn.innerHTML = `
      <span>${escapeHtml(sec.name)} <strong class="roadmap-chip-repeat">${sec.repeat || 1}x</strong></span>
      <span class="section-jump-time mono num">${formatTime(sec.start_sec)}</span>
    `;
    btn.addEventListener("click", () => {
      seekToTime(sec.start_sec, true);
      const secEl = document.getElementById(`chord-section-${idx}`);
      if (secEl) secEl.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    els.sectionJumpList.appendChild(btn);
  });
}

/* ---------- Section & Bar Mutation Helpers ---------- */

function updateSectionRepeat(sIdx, delta) {
  const sections = state.session?.arrangement?.sections;
  if (!sections || !sections[sIdx]) return;
  const current = Number(sections[sIdx].repeat) || 1;
  sections[sIdx].repeat = Math.max(1, Math.min(8, current + delta));
  saveCustomSections();
  renderTransposedViews();
}

function moveSection(sIdx, dir) {
  const sections = state.session?.arrangement?.sections;
  if (!sections) return;
  const target = sIdx + dir;
  if (target < 0 || target >= sections.length) return;
  const [moved] = sections.splice(sIdx, 1);
  sections.splice(target, 0, moved);
  saveCustomSections();
  renderTransposedViews();
}

function duplicateSection(sIdx) {
  const sections = state.session?.arrangement?.sections;
  if (!sections || !sections[sIdx]) return;
  const copy = deepClone(sections[sIdx]);
  copy.name = `${copy.name} (Salinan)`;
  sections.splice(sIdx + 1, 0, copy);
  saveCustomSections();
  renderTransposedViews();
  showToast(`Bagian "${sections[sIdx].name}" diduplikasi.`);
}

function deleteSection(sIdx) {
  const sections = state.session?.arrangement?.sections;
  if (!sections || sections.length <= 1) {
    showToast("Minimal harus tersisa 1 bagian lagu.");
    return;
  }
  const removed = sections.splice(sIdx, 1)[0];
  saveCustomSections();
  renderTransposedViews();
  showToast(`Bagian "${removed.name}" dihapus.`);
}

function addBarToSection(sIdx) {
  const sections = state.session?.arrangement?.sections;
  if (!sections || !sections[sIdx]) return;
  const sec = sections[sIdx];
  const lastBar = sec.bars[sec.bars.length - 1];
  const startSec = lastBar ? lastBar.end_sec : sec.start_sec || 0;
  const barDur =
    lastBar && lastBar.end_sec > lastBar.start_sec ? lastBar.end_sec - lastBar.start_sec : 3.2;
  const defaultChord = lastBar ? lastBar.chord : getSourceKey().split(" ")[0] || "C";
  sec.bars.push({
    start_sec: round2(startSec),
    end_sec: round2(startSec + barDur),
    chord: defaultChord,
    reharm_chord: defaultChord,
    note: "",
    not_angka: "",
  });
  sec.end_sec = round2(startSec + barDur);
  saveCustomSections();
  renderTransposedViews();
  openBarEditor(sIdx, sec.bars.length - 1);
}

/* ---------- Bar Editor Dialog ---------- */

function openBarEditor(sIdx, bIdx) {
  const sec = state.session?.arrangement?.sections?.[sIdx];
  const bar = sec?.bars?.[bIdx];
  if (!sec || !bar) return;

  state.editingTarget = { sIdx, bIdx };
  els.barEditorContext.textContent = `${sec.name} · Bar ${bIdx + 1} (${formatTime(bar.start_sec)})`;
  els.editBarChord.value = txChord(bar.chord);
  els.editBarReharm.value = txChord(bar.reharm_chord || bar.chord);
  els.editBarNotAngka.value = bar.not_angka || "";
  els.editBarLyric.value = bar.lyric || "";
  els.editBarNote.value = bar.note || "";
  updateBarDialogNaPreview();

  if (typeof els.barEditorDialog.showModal === "function") {
    els.barEditorDialog.showModal();
  } else {
    els.barEditorDialog.setAttribute("open", "true");
  }
  els.editBarChord.focus();
  els.editBarChord.select();
}

function updateBarDialogNaPreview() {
  const val = els.editBarNotAngka.value.trim();
  els.editBarNaPreview.innerHTML = val
    ? renderNotAngkaHtml(val)
    : `<span class="empty-copy">Belum ada not angka</span>`;
}

function saveBarEditorChanges() {
  if (!state.editingTarget || !state.session) return;
  const { sIdx, bIdx } = state.editingTarget;
  const bar = state.session.arrangement?.sections?.[sIdx]?.bars?.[bIdx];
  if (!bar) return;

  const newChordInput = els.editBarChord.value.trim();
  if (!newChordInput) return;

  const newReharmInput = els.editBarReharm.value.trim() || newChordInput;
  bar.chord = txToSourceKey(newChordInput);
  bar.reharm_chord = txToSourceKey(newReharmInput);
  bar.not_angka = els.editBarNotAngka.value.trim();
  bar.lyric = els.editBarLyric.value.trim();
  bar.note = els.editBarNote.value.trim();

  saveCustomSections();
  closeBarEditor();
  renderTransposedViews();
  showToast("Perubahan bar disimpan.");
}

function deleteEditingBar() {
  if (!state.editingTarget || !state.session) return;
  const { sIdx, bIdx } = state.editingTarget;
  const sec = state.session.arrangement?.sections?.[sIdx];
  if (!sec || sec.bars.length <= 1) {
    showToast("Minimal harus tersisa 1 bar di dalam bagian.");
    return;
  }
  sec.bars.splice(bIdx, 1);
  saveCustomSections();
  closeBarEditor();
  renderTransposedViews();
  showToast("Bar dihapus.");
}

function closeBarEditor() {
  state.editingTarget = null;
  if (typeof els.barEditorDialog.close === "function") {
    els.barEditorDialog.close();
  } else {
    els.barEditorDialog.removeAttribute("open");
  }
}

/* ---------- Chord Grid Renderer ---------- */

function renderChordGrid() {
  const sections = state.session?.arrangement?.sections || [];
  els.chordSectionsContainer.innerHTML = "";

  if (!sections.length) {
    els.chordSectionsContainer.innerHTML = `<div class="empty-slot">Tidak ada bagian chord tersedia. Klik <strong>+ Bagian</strong> untuk membuat progresi sendiri.</div>`;
    return;
  }

  sections.forEach((sec, sIdx) => {
    const block = document.createElement("article");
    block.className = "section-block";
    block.id = `chord-section-${sIdx}`;

    const header = document.createElement("div");
    header.className = "section-block-header";

    const leftDiv = document.createElement("div");
    leftDiv.className = "section-block-left";

    if (state.editMode) {
      const nameInput = document.createElement("input");
      nameInput.type = "text";
      nameInput.className = "section-name-input";
      nameInput.value = sec.name;
      nameInput.ariaLabel = `Nama bagian ${sIdx + 1}`;
      nameInput.addEventListener("change", () => {
        sec.name = nameInput.value.trim() || sec.name;
        saveCustomSections();
        renderSongRoadmap();
        renderSectionJumpNav();
      });
      leftDiv.appendChild(nameInput);
    } else {
      const titleEl = document.createElement("h3");
      titleEl.className = "section-block-title";
      titleEl.textContent = sec.name;
      leftDiv.appendChild(titleEl);
    }

    const repeatWrap = document.createElement("div");
    repeatWrap.className = "repeat-stepper";
    repeatWrap.title = "Atur berapa kali bagian ini dimainkan";
    repeatWrap.innerHTML = `
      <button type="button" class="repeat-btn" data-delta="-1" aria-label="Kurangi pengulangan">-</button>
      <span class="repeat-count-val">${sec.repeat || 1}x</span>
      <button type="button" class="repeat-btn" data-delta="1" aria-label="Tambah pengulangan">+</button>
    `;
    repeatWrap.querySelectorAll(".repeat-btn").forEach((rBtn) => {
      rBtn.addEventListener("click", () => {
        updateSectionRepeat(sIdx, Number(rBtn.dataset.delta));
      });
    });
    leftDiv.appendChild(repeatWrap);

    const rightDiv = document.createElement("div");
    rightDiv.className = "section-controls";

    if (state.editMode) {
      const upBtn = document.createElement("button");
      upBtn.type = "button";
      upBtn.className = "sec-mini-btn";
      upBtn.textContent = "Naik";
      upBtn.disabled = sIdx === 0;
      upBtn.addEventListener("click", () => moveSection(sIdx, -1));

      const downBtn = document.createElement("button");
      downBtn.type = "button";
      downBtn.className = "sec-mini-btn";
      downBtn.textContent = "Turun";
      downBtn.disabled = sIdx === sections.length - 1;
      downBtn.addEventListener("click", () => moveSection(sIdx, 1));

      const dupBtn = document.createElement("button");
      dupBtn.type = "button";
      dupBtn.className = "sec-mini-btn";
      dupBtn.textContent = "Duplikat";
      dupBtn.addEventListener("click", () => duplicateSection(sIdx));

      const addBarBtn = document.createElement("button");
      addBarBtn.type = "button";
      addBarBtn.className = "sec-mini-btn";
      addBarBtn.textContent = "+ Bar";
      addBarBtn.addEventListener("click", () => addBarToSection(sIdx));

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "sec-mini-btn is-danger";
      delBtn.textContent = "Hapus";
      delBtn.addEventListener("click", () => deleteSection(sIdx));

      rightDiv.append(upBtn, downBtn, dupBtn, addBarBtn, delBtn);
    } else {
      const timeSpan = document.createElement("span");
      timeSpan.className = "section-block-time mono num";
      timeSpan.textContent = `${formatTime(sec.start_sec)} – ${formatTime(sec.end_sec)}`;
      rightDiv.appendChild(timeSpan);
    }

    header.append(leftDiv, rightDiv);
    block.appendChild(header);

    const grid = document.createElement("div");
    grid.className = "chord-grid";

    (sec.bars || []).forEach((bar, bIdx) => {
      const barKey = `${sIdx}-${bIdx}`;
      const origT = txChord(bar.chord);
      const reharmT = txChord(bar.reharm_chord || bar.chord);
      const isReharmMode = state.chordMode === "reharm";
      const displayChord = isReharmMode ? reharmT : origT;
      const changedInReharm = isReharmMode && reharmT !== origT;

      const cell = document.createElement("button");
      cell.type = "button";
      cell.className = `chord-cell${state.activeBarKey === barKey ? " is-playing" : ""}${state.editMode ? " is-edit-mode" : ""}`;
      cell.dataset.barKey = barKey;
      cell.title = state.editMode
        ? `Klik untuk mengedit chord & not angka Bar ${bIdx + 1}`
        : `Lompat ke ${formatTime(bar.start_sec)} (${displayChord}) · Klik ganda untuk edit`;

      cell.innerHTML = `
        <div class="chord-cell-top">
          <span class="chord-cell-time mono num">${formatTime(bar.start_sec)}</span>
          ${
            state.editMode
              ? `<span class="chord-edit-badge">Edit</span>`
              : changedInReharm
                ? `<span class="chord-reharm-tag">Reharm</span>`
                : ""
          }
        </div>
        <span class="chord-symbol">${escapeHtml(displayChord)}</span>
        ${changedInReharm ? `<span class="chord-orig-ref mono">Asli: ${escapeHtml(origT)}</span>` : ""}
        ${bar.not_angka ? `<span class="chord-bar-na na-line-inline">${renderNotAngkaHtml(bar.not_angka)}</span>` : ""}
        ${bar.lyric ? `<span class="chord-bar-lyric">${escapeHtml(bar.lyric)}</span>` : ""}
        ${state.showBarNotes && bar.note ? `<span class="chord-note">${escapeHtml(bar.note)}</span>` : ""}
      `;

      cell.addEventListener("click", () => {
        if (state.editMode) {
          openBarEditor(sIdx, bIdx);
        } else {
          seekToTime(bar.start_sec, true);
        }
      });

      cell.addEventListener("dblclick", (e) => {
        e.preventDefault();
        openBarEditor(sIdx, bIdx);
      });

      grid.appendChild(cell);
    });

    block.appendChild(grid);
    els.chordSectionsContainer.appendChild(block);
  });
}

function renderArrangementSuggestions() {
  const sug = state.session?.arrangement?.arrangement_suggestions;
  if (!sug) {
    els.arrangementSection.hidden = true;
    return;
  }

  els.arrangementSection.hidden = false;

  const passing = sug.passing_chords || [];
  const voicing = sug.voicing_substitutions || [];
  const modulation = sug.modulation_options || [];
  const medley = sug.medley_transitions || [];

  els.countPassing.textContent = String(passing.length);
  els.countVoicing.textContent = String(voicing.length);
  els.countModulation.textContent = String(modulation.length);
  els.countMedley.textContent = String(medley.length);

  els.listPassingChords.innerHTML = passing.length
    ? passing
        .map(
          (item) => `
      <div class="arr-item">
        <div class="arr-item-head">
          <span class="arr-item-title">${escapeHtml(item.location)}</span>
          <span class="arr-item-code">${escapeHtml(txProg(item.suggested_passing))}</span>
        </div>
        <div class="arr-item-sub">Asli: ${escapeHtml(txProg(item.original_transition))}</div>
        <p class="arr-item-desc">${escapeHtml(item.explanation)}</p>
      </div>`
        )
        .join("")
    : `<p class="empty-copy">Tidak ada saran passing chord.</p>`;

  els.listVoicingSubs.innerHTML = voicing.length
    ? voicing
        .map(
          (item) => `
      <div class="arr-item">
        <div class="arr-item-head">
          <span class="arr-item-title">${escapeHtml(txChord(item.original))} → ${escapeHtml(txChord(item.suggested))}</span>
        </div>
        <div class="arr-item-sub">${escapeHtml(txProg(item.keyboard_voicing))}</div>
        <p class="arr-item-desc">${escapeHtml(item.context)}</p>
      </div>`
        )
        .join("")
    : `<p class="empty-copy">Tidak ada saran substitusi voicing.</p>`;

  els.listModulation.innerHTML = modulation.length
    ? modulation
        .map((item) => {
          const shift = Number(item.semitone_shift) || 0;
          const shiftedTargetKey = transposeKey(getActiveKey(), shift);
          return `
      <div class="arr-item">
        <div class="arr-item-head">
          <span class="arr-item-title">Ke ${escapeHtml(shiftedTargetKey)} (${shift >= 0 ? "+" : ""}${shift} st)</span>
        </div>
        <div class="arr-item-sub">${escapeHtml(txProg(item.pivot_progression))}</div>
        <p class="arr-item-desc">${escapeHtml(item.placement_tip)}</p>
      </div>`;
        })
        .join("")
    : `<p class="empty-copy">Tidak ada saran modulasi.</p>`;

  els.listMedley.innerHTML = medley.length
    ? medley
        .map(
          (item) => `
      <div class="arr-item">
        <div class="arr-item-head">
          <span class="arr-item-title">${escapeHtml(item.target_feel)}</span>
        </div>
        <div class="arr-item-sub">${escapeHtml(txProg(item.bridge_progression))}</div>
        <p class="arr-item-desc">${escapeHtml(item.tip)}</p>
      </div>`
        )
        .join("")
    : `<p class="empty-copy">Tidak ada ide jembatan medley.</p>`;
}

function renderRawTimelineTable() {
  const timeline = state.session?.analysis?.chord_timeline || [];
  els.rawCountMeta.textContent = `${timeline.length} baris`;
  els.rawTimelineTbody.innerHTML = "";

  if (!timeline.length) {
    els.rawTimelineTbody.innerHTML = `<tr><td colspan="6" class="empty-cell">Belum ada data timeline audio.</td></tr>`;
    return;
  }

  for (const ev of timeline) {
    const tr = document.createElement("tr");
    tr.dataset.start = String(ev.start_sec);
    tr.dataset.end = String(ev.end_sec);
    const confPct = Math.round((Number(ev.confidence) || 0) * 100);
    tr.innerHTML = `
      <td class="num mono">${ev.bar ?? "—"}</td>
      <td class="num mono">${formatTime(ev.start_sec)}</td>
      <td class="num mono">${formatTime(ev.end_sec)}</td>
      <td class="mono">${escapeHtml(ev.chord)}</td>
      <td class="mono"><strong>${escapeHtml(txChord(ev.chord))}</strong></td>
      <td class="num mono">${confPct}%</td>
    `;
    tr.addEventListener("click", () => seekToTime(ev.start_sec, true));
    els.rawTimelineTbody.appendChild(tr);
  }
}

/* ---------- Local ChordPro + Not Angka Lyrics (100% Browser Only) ---------- */

function hideMissingLyricsHelper() {
  if (els.missingLyricsHelper) els.missingLyricsHelper.hidden = true;
}

function showMissingLyricsHelper(songTitle, videoId) {
  if (!els.missingLyricsHelper) return;
  els.missingLyricsTitle.textContent = `Lirik otomatis belum tersedia di LRCLIB untuk "${songTitle || "lagu ini"}".`;
  if (els.openYtDescLink) {
    els.openYtDescLink.href = videoId
      ? `https://www.youtube.com/watch?v=${videoId}`
      : "https://www.youtube.com";
    els.openYtDescLink.hidden = !videoId;
  }
  els.missingLyricsHelper.hidden = false;
}

function applyRawPastedLyrics(rawText) {
  if (!state.session) return;
  const text = String(rawText || "").trim();
  if (!text) {
    showToast("Tempel teks lirik atau deskripsi YouTube terlebih dahulu.");
    return;
  }
  const chordPro = buildChordProFromPastedLyrics(
    text,
    state.session.arrangement?.sections || []
  );
  if (!chordPro) {
    showToast("Tidak ditemukan baris lirik yang dapat disusun dari teks tersebut.");
    return;
  }
  els.chordproTextarea.value = chordPro;
  saveLocalChordPro();
  renderChordProPreview();
  hideMissingLyricsHelper();
  if (els.quickPasteLyricsInput) els.quickPasteLyricsInput.value = "";
  els.localSaveStatus.textContent = "Lirik & chord berhasil disusun 100% lokal di browser.";
  showToast("Chord berhasil disusun tepat di atas lirik.");
}

function loadLocalChordPro() {
  hideMissingLyricsHelper();
  let hasStoredLyrics = false;
  try {
    let saved = localStorage.getItem(getStorageKey());
    if (saved && saved.trim()) {
      hasStoredLyrics = true;
    } else if (state.session?.arrangement?.ai_mode === "sample") {
      saved = SAMPLE_CHORDPRO_DEFAULT;
    } else if (state.session?.video?.local_description) {
      // Local backend already retrieved YouTube description via yt-dlp -> extract lyrics 100% locally in JS!
      const fromDesc = buildChordProFromPastedLyrics(
        state.session.video.local_description,
        state.session.arrangement?.sections || []
      );
      if (fromDesc) {
        saved = fromDesc;
        hasStoredLyrics = true;
      } else {
        saved = buildSeededChordProString();
      }
    } else if (state.session) {
      saved = buildSeededChordProString();
    }
    els.chordproTextarea.value = saved || "";
    els.localSaveStatus.textContent = saved
      ? "100% Lokal (lirik tidak pernah dikirim ke AI)"
      : "Kosong (100% lokal)";
  } catch {
    els.localSaveStatus.textContent = "localStorage tidak tersedia";
  }

  if (els.lyricsSearchInput && state.session?.video?.title) {
    const mode = state.session.arrangement?.ai_mode;
    els.lyricsSearchInput.value =
      mode === "sample" ? "" : cleanYouTubeTitleForLyrics(state.session.video.title);
  }

  renderChordProPreview();

  if (
    !hasStoredLyrics &&
    state.session?.video?.video_id &&
    state.session?.arrangement?.ai_mode !== "sample"
  ) {
    autoFetchLyricsForSession(state.session.video.title, true);
  }
}

async function autoFetchLyricsForSession(queryTitle, silent = false) {
  if (!state.session) return;
  const query = String(queryTitle || "").trim();
  if (!query) {
    if (!silent) showToast("Ketik judul lagu di kotak Cari Lirik terlebih dahulu.");
    return;
  }

  const expectedVideoId = state.session.video?.video_id || "";
  if (els.fetchLyricsBtn) {
    els.fetchLyricsBtn.disabled = true;
    els.fetchLyricsBtn.textContent = "Mencari...";
  }
  els.localSaveStatus.textContent = `Mencari lirik "${query}" langsung di browser...`;

  try {
    const found = await searchLyricsFromLrclib(
      query,
      Number(state.session.video?.duration) || 0
    );
    if ((state.session?.video?.video_id || "") !== expectedVideoId) return;

    if (!found) {
      showMissingLyricsHelper(state.session.video?.title || query, expectedVideoId);
      els.localSaveStatus.textContent =
        "Lirik belum ada di LRCLIB. Tempel lirik / deskripsi YouTube pada kotak di atas.";
      if (!silent) {
        showToast("Lirik belum ada di database publik. Tempel lirik dari deskripsi YouTube.");
      }
      return;
    }

    const alignedChordPro = buildChordProFromLyrics(
      found,
      state.session.arrangement?.sections || [],
      Number(state.session.video?.duration) || 180
    );
    if (alignedChordPro) {
      hideMissingLyricsHelper();
      els.chordproTextarea.value = alignedChordPro;
      saveLocalChordPro();
      renderChordProPreview();
      const syncTag = found.syncedLyrics ? "sinkron ketukan" : "teks lirik";
      els.localSaveStatus.textContent = `Lirik "${found.trackName}" (${syncTag}) dimuat 100% lokal di browser.`;
      if (!silent) {
        showToast(`Lirik "${found.trackName}" berhasil dimuat dengan chord di atasnya.`);
      }
    }
  } finally {
    if (els.fetchLyricsBtn) {
      els.fetchLyricsBtn.disabled = false;
      els.fetchLyricsBtn.textContent = "Cari Lirik";
    }
  }
}

function buildSeededChordProString() {
  if (!state.session) return "";
  const sections = state.session.arrangement?.sections || [];
  const lines = [];
  for (const sec of sections) {
    const repLabel = sec.repeat && sec.repeat > 1 ? ` (${sec.repeat}x)` : " (1x)";
    lines.push(`{c: ${sec.name}${repLabel}}`);

    const bars = sec.bars || [];
    const naParts = bars.map((b) => b.not_angka).filter(Boolean);
    if (naParts.length) {
      lines.push(`n: | ${naParts.join(" | ")} |`);
    }

    for (let i = 0; i < bars.length; i += 4) {
      const slice = bars.slice(i, i + 4);
      const row = slice
        .map((b) => {
          const c = state.chordMode === "reharm" && b.reharm_chord ? b.reharm_chord : b.chord;
          const lyricText = b.lyric ? b.lyric : "ketik lirik bar ini";
          return `[${c}]${lyricText}`;
        })
        .join(" | ");
      lines.push(`| ${row} |`);
    }
    lines.push("");
  }
  return lines.join("\n").trim();
}

function saveLocalChordPro() {
  try {
    localStorage.setItem(getStorageKey(), els.chordproTextarea.value);
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, "0");
    const mm = String(now.getMinutes()).padStart(2, "0");
    els.localSaveStatus.textContent = `Tersimpan lokal pukul ${hh}:${mm}`;
  } catch {
    els.localSaveStatus.textContent = "Gagal menyimpan ke localStorage";
  }
}

function findSectionRepeatByHeading(headingText, session = state.session) {
  const cleanName = String(headingText || "")
    .replace(/\s*\(\d+\s*x\)\s*$/i, "")
    .trim();
  const sections = session?.arrangement?.sections || [];
  const match = sections.find(
    (s) => String(s.name || "").trim().toLowerCase() === cleanName.toLowerCase()
  );
  return {
    title: cleanName || headingText,
    repeat: match ? Number(match.repeat) || 1 : null,
  };
}

function renderChordProHtmlString(
  rawText,
  semitones,
  targetKey,
  options = {}
) {
  if (!rawText || !rawText.trim()) return "";
  const showLyrics = options.showLyrics !== undefined ? options.showLyrics : state.showLyrics;
  const chordMode = options.chordMode || state.chordMode;
  const sessionRef = options.session || state.session;
  const isReharm = chordMode === "reharm";

  const lines = parseChordProLines(rawText, 0, { targetKey });
  return lines
    .map((line) => {
      if (line.type === "empty") return `<div class="cp-empty-line"></div>`;
      if (line.type === "section" || line.type === "directive") {
        const info = findSectionRepeatByHeading(line.text, sessionRef);
        const repBadge = info.repeat
          ? `<span class="cp-section-repeat-pill">${info.repeat}x</span>`
          : "";
        return `<div class="cp-section-heading-row"><span class="cp-section-title-text">${escapeHtml(info.title)}</span>${repBadge}</div>`;
      }
      if (line.type === "notangka") {
        return `<div class="cp-notangka-row"><span class="na-line">${renderNotAngkaHtml(line.text)}</span></div>`;
      }

      if (!showLyrics) {
        const chordOnlySlots = (line.segments || [])
          .filter((seg) => seg.chord)
          .map((seg) => {
            const origTx = transposeChord(seg.chord, semitones, { targetKey });
            const chosenSrc = isReharm
              ? getReharmonizedSourceChord(seg.chord, sessionRef)
              : seg.chord;
            const finalTx = transposeChord(chosenSrc, semitones, { targetKey });
            const changed = isReharm && finalTx !== origTx;
            return `<span class="cp-chord-only-slot${changed ? " is-reharm" : ""}">${escapeHtml(finalTx)}</span>`;
          });
        if (!chordOnlySlots.length) return "";
        const sep = state.showBeatBars ? `<span class="cp-beat-bar">|</span>` : "";
        return `<div class="cp-line is-lyrics-off">${sep}${chordOnlySlots.join(sep)}${sep}</div>`;
      }

      const pairs = (line.segments || [])
        .map((seg) => {
          let chordHtml = " ";
          let reharmChanged = false;
          if (seg.chord) {
            const origTx = transposeChord(seg.chord, semitones, { targetKey });
            const chosenSrc = isReharm
              ? getReharmonizedSourceChord(seg.chord, sessionRef)
              : seg.chord;
            const finalTx = transposeChord(chosenSrc, semitones, { targetKey });
            chordHtml = escapeHtml(finalTx);
            reharmChanged = isReharm && finalTx !== origTx;
          }

          let lyricHtml = escapeHtml(seg.lyric || " ");
          if (state.showBeatBars) {
            lyricHtml = lyricHtml.replaceAll("|", `<span class="cp-beat-bar">|</span>`);
          } else {
            lyricHtml = lyricHtml.replaceAll("|", "");
          }
          return `
          <span class="cp-pair">
            <span class="cp-chord-pill${reharmChanged ? " is-reharm-diff" : ""}">${chordHtml}</span>
            <span class="cp-lyric">${lyricHtml}</span>
          </span>`;
        })
        .join("");
      return `<div class="cp-line">${pairs}</div>`;
    })
    .join("");
}

function renderChordProPreview() {
  const raw = els.chordproTextarea.value || "";
  if (!raw.trim()) {
    els.chordproPreview.innerHTML = `<p class="empty-copy">Tempel lirik di editor sebelah kanan, letakkan kursor tepat di suku kata ketukan chord, lalu klik tombol chord untuk menaruh chord tepat di atas lirik.</p>`;
    return;
  }
  els.chordproPreview.innerHTML = renderChordProHtmlString(
    raw,
    state.semitones,
    getActiveKey()
  );
}

function seedChordProFromGrid() {
  if (!state.session) {
    showToast("Muat lagu atau contoh terlebih dahulu.");
    return;
  }
  els.chordproTextarea.value = buildSeededChordProString();
  saveLocalChordPro();
  renderChordProPreview();
  showToast("Lembar lirik & chord disinkronkan dari Chord Grid.");
}

/* ---------- Export: Copy Plain Text & Print/PDF ---------- */

function buildPlainTextSheet() {
  if (!state.session) return "";
  const { video, analysis, arrangement } = state.session;
  const activeKey = getActiveKey();
  const modeLabel = state.chordMode === "reharm" ? "Reharmonisasi" : "Asli";
  const sections = arrangement?.sections || [];
  const roadmap = sections.map((s) => `${s.name} (${s.repeat || 1}x)`).join(" -> ");

  const lines = [
    `${video.title || video.video_id}`,
    ...(state.activeSavedEntry
      ? [
          `Acara: ${state.activeSavedEntry.eventName} | Tanggal: ${formatIndonesianDate(state.activeSavedEntry.eventDate)}${state.activeSavedEntry.setlistNote ? ` | Catatan: ${state.activeSavedEntry.setlistNote}` : ""}`,
        ]
      : []),
    `Do = ${activeKey} (Asli: ${getSourceKey()}, Shift: ${state.semitones >= 0 ? "+" : ""}${state.semitones} st) | Tempo: ${Math.round(analysis.bpm)} BPM | Birama: ${analysis.time_signature} | Versi: ${modeLabel}`,
    `Urutan Lagu: ${roadmap}`,
    "=".repeat(72),
    "",
  ];

  for (const sec of sections) {
    lines.push(`[${sec.name} — ${sec.repeat || 1}x] (${formatTime(sec.start_sec)} - ${formatTime(sec.end_sec)})`);
    const bars = sec.bars || [];
    for (let i = 0; i < bars.length; i += 4) {
      const slice = bars.slice(i, i + 4);
      const row = slice
        .map((b) => {
          const c = state.chordMode === "reharm" && b.reharm_chord ? b.reharm_chord : b.chord;
          return txChord(c).padEnd(10, " ");
        })
        .join(" | ");
      lines.push(`| ${row} |`);
      if (slice.some((b) => b.not_angka)) {
        const naRow = slice
          .map((b) => normalizeNotAngkaText(b.not_angka || "").padEnd(10, " "))
          .join(" | ");
        lines.push(`| ${naRow} |`);
      }
    }
    lines.push("");
  }

  const localLyrics = (els.chordproTextarea.value || "").trim();
  if (localLyrics) {
    lines.push("LIRIK, CHORD & NOT ANGKA (TRANSPOSED)", "-".repeat(48));
    const parsed = parseChordProLines(localLyrics, state.semitones, { targetKey: activeKey });
    for (const ln of parsed) {
      if (ln.type === "empty") lines.push("");
      else if (ln.type === "section" || ln.type === "directive") lines.push(`[${ln.text}]`);
      else if (ln.type === "notangka") lines.push(`Not: ${normalizeNotAngkaText(ln.text)}`);
      else {
        const merged = (ln.segments || [])
          .map((s) => `${s.chord ? `[${s.chord}]` : ""}${s.lyric}`)
          .join("");
        lines.push(merged);
      }
    }
  }

  return lines.join("\n");
}

function buildSongSheetHtml({
  session,
  semitones,
  activeKey,
  chordMode,
  chordProText,
  savedMeta,
}) {
  const { video, analysis, arrangement } = session;
  const sourceKey =
    arrangement?.cleaned_key || analysis?.detected_key || "C major";
  const txC = (c) => transposeChord(c, semitones, { targetKey: activeKey });
  const txP = (t) => transposeProgressionText(t, semitones, { targetKey: activeKey });
  const modeLabel = chordMode === "reharm" ? "Versi Reharmonisasi" : "Versi Asli";
  const sections = arrangement?.sections || [];
  const roadmap = sections.map((s) => `${s.name} (${s.repeat || 1}x)`).join(" → ");

  const sectionsHtml = sections
    .map((sec) => {
      const barsHtml = (sec.bars || [])
        .map((b) => {
          const chosen = chordMode === "reharm" && b.reharm_chord ? b.reharm_chord : b.chord;
          return `
            <div class="print-bar">
              <div class="print-bar-chord">${escapeHtml(txC(chosen))}</div>
              ${b.not_angka ? `<div class="na-line-inline">${renderNotAngkaHtml(b.not_angka)}</div>` : ""}
              ${b.note ? `<div class="print-bar-note">${escapeHtml(b.note)}</div>` : ""}
            </div>`;
        })
        .join("");
      return `
        <div class="print-section">
          <h2>${escapeHtml(sec.name)} · ${sec.repeat || 1}x (${formatTime(sec.start_sec)} – ${formatTime(sec.end_sec)})</h2>
          <div class="print-grid">${barsHtml}</div>
        </div>`;
    })
    .join("");

  const sug = arrangement?.arrangement_suggestions || {};
  const tips = [
    ...(sug.passing_chords || []).map(
      (p) => `Passing (${p.location}): ${txP(p.suggested_passing)} — ${p.explanation}`
    ),
    ...(sug.voicing_substitutions || []).map(
      (v) => `Voicing (${txC(v.original)} → ${txC(v.suggested)}): ${txP(v.keyboard_voicing)}`
    ),
    ...(sug.modulation_options || []).map(
      (m) => `Overtone (${transposeKey(activeKey, Number(m.semitone_shift) || 0)}): ${txP(m.pivot_progression)}`
    ),
  ];

  const tipsHtml = tips.length
    ? `<div class="print-section">
        <h2>Catatan Aransemen Keyboard &amp; Band</h2>
        <ul class="print-notes-list">${tips.map((t) => `<li>${escapeHtml(t)}</li>`).join("")}</ul>
      </div>`
    : "";

  const renderedLyrics = renderChordProHtmlString(chordProText || "", semitones, activeKey, {
    showLyrics: state.showLyrics,
    chordMode,
    session,
  });
  const chordProHtml = renderedLyrics
    ? `<div class="print-section">
        <h2>Lirik, Chord &amp; Not Angka (Do = ${escapeHtml(activeKey)})</h2>
        <div>${renderedLyrics}</div>
      </div>`
    : "";

  const eventMetaHtml = savedMeta
    ? `<div class="print-meta">Acara: ${escapeHtml(savedMeta.eventName)} · ${escapeHtml(formatIndonesianDate(savedMeta.eventDate))}${savedMeta.setlistNote ? ` · ${escapeHtml(savedMeta.setlistNote)}` : ""}</div>`
    : "";

  return `
    <div class="print-header">
      <h1 class="print-title">${escapeHtml(video.title || video.video_id)}</h1>
      ${eventMetaHtml}
      <div class="print-meta">
        Do = ${escapeHtml(activeKey)} (Asli: ${escapeHtml(sourceKey)}) ·
        Tempo: ${Math.round(analysis.bpm)} BPM ·
        Birama: ${escapeHtml(analysis.time_signature)} ·
        ${escapeHtml(modeLabel)}
      </div>
      <div class="print-meta">Urutan Lagu: ${escapeHtml(roadmap)}</div>
    </div>
    ${sectionsHtml}
    ${chordProHtml}
    ${tipsHtml}
  `;
}

function buildPrintSheet() {
  if (!state.session) return;
  els.printSheet.innerHTML = buildSongSheetHtml({
    session: state.session,
    semitones: state.semitones,
    activeKey: getActiveKey(),
    chordMode: state.chordMode,
    chordProText: els.chordproTextarea.value || "",
    savedMeta: state.activeSavedEntry,
  });
}

async function handleExportCurrentPdf() {
  if (!state.session) return;
  const prevText = els.exportPdfBtn.textContent;
  els.exportPdfBtn.disabled = true;
  els.exportPdfBtn.textContent = "Membuat PDF...";

  try {
    const html = buildSongSheetHtml({
      session: state.session,
      semitones: state.semitones,
      activeKey: getActiveKey(),
      chordMode: state.chordMode,
      chordProText: els.chordproTextarea.value || "",
      savedMeta: state.activeSavedEntry,
    });
    const filename = buildPdfFilename({
      eventName: state.activeSavedEntry?.eventName,
      eventDate: state.activeSavedEntry?.eventDate,
      songTitle: state.session.video?.title || state.session.video?.video_id,
      activeKey: getActiveKey(),
    });
    await downloadHtmlAsPdf(html, filename);
    showToast(`File PDF diunduh: ${filename}`);
  } catch (err) {
    showToast(`Export PDF langsung gagal (${err.message}). Membuka dialog Cetak / Simpan PDF.`);
    buildPrintSheet();
    window.print();
  } finally {
    els.exportPdfBtn.disabled = false;
    els.exportPdfBtn.textContent = prevText;
  }
}

async function handleExportSetlistPdf() {
  const filtered = filterSavedEntries(state.savedLibrary, {
    query: els.savedSearchInput?.value || "",
    eventName: els.savedEventFilter?.value || "",
  });
  if (!filtered.length) {
    showToast("Belum ada lagu di daftar tersimpan untuk diekspor ke PDF.");
    return;
  }

  const prevText = els.exportSetlistPdfBtn.textContent;
  els.exportSetlistPdfBtn.disabled = true;
  els.exportSetlistPdfBtn.textContent = "Membuat PDF...";

  try {
    const blocks = filtered
      .filter((entry) => entry && entry.session)
      .map((entry, idx) => {
        const songHtml = buildSongSheetHtml({
          session: entry.session,
          semitones: Number(entry.semitones) || 0,
          activeKey: entry.activeKey || "C major",
          chordMode: entry.chordMode || "original",
          chordProText: entry.chordProText || "",
          savedMeta: {
            eventName: entry.eventName,
            eventDate: entry.eventDate,
            setlistNote: entry.setlistNote,
          },
        });
        return idx === 0 ? songHtml : `<div class="pdf-page-break"></div>${songHtml}`;
      });

    const chosenEvent = els.savedEventFilter?.value || filtered[0]?.eventName || "Setlist";
    const filename = buildPdfFilename({
      eventName: `Setlist-${chosenEvent}`,
      eventDate: filtered[0]?.eventDate || todayIsoDate(),
    });
    await downloadHtmlAsPdf(blocks.join(""), filename);
    showToast(`PDF Setlist (${blocks.length} lagu) diunduh: ${filename}`);
  } catch (err) {
    showToast(`Gagal ekspor PDF Setlist: ${err.message}`);
  } finally {
    els.exportSetlistPdfBtn.disabled = false;
    els.exportSetlistPdfBtn.textContent = prevText;
  }
}

/* ---------- Saved Event & Setlist Library ---------- */

function todayIsoDate() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function refreshSavedLibraryState() {
  state.savedLibrary = loadSavedLibrary();
  renderSavedLibraryUI();
}

function populateSavedEventFilters() {
  const uniqueEvents = Array.from(
    new Set(state.savedLibrary.map((e) => e.eventName).filter(Boolean))
  ).sort((a, b) => a.localeCompare(b));

  const prevSelected = els.savedEventFilter.value;
  els.savedEventFilter.innerHTML = `<option value="">Semua Acara</option>`;
  els.savedEventSuggestions.innerHTML = "";

  for (const name of uniqueEvents) {
    const opt = document.createElement("option");
    opt.value = name;
    opt.textContent = name;
    if (name === prevSelected) opt.selected = true;
    els.savedEventFilter.appendChild(opt);

    const dOpt = document.createElement("option");
    dOpt.value = name;
    els.savedEventSuggestions.appendChild(dOpt);
  }
}

function renderSavedLibraryUI() {
  const total = state.savedLibrary.length;
  els.savedTabCount.textContent = String(total);
  populateSavedEventFilters();

  const filtered = filterSavedEntries(state.savedLibrary, {
    query: els.savedSearchInput?.value || "",
    eventName: els.savedEventFilter?.value || "",
  });

  els.savedCountMeta.textContent =
    filtered.length === total
      ? `${total} tersimpan`
      : `${filtered.length} dari ${total} tersimpan`;

  if (!filtered.length) {
    els.savedLibraryList.innerHTML =
      total === 0
        ? `<p class="empty-copy">Belum ada aransemen tersimpan. Klik tombol <strong>Simpan</strong> di kanan atas untuk menyimpan lagu beserta nama acara dan tanggal.</p>`
        : `<p class="empty-copy">Tidak ada entri yang cocok dengan filter pencarian.</p>`;
    return;
  }

  els.savedLibraryList.innerHTML = "";
  for (const entry of filtered) {
    const sections = entry.session?.arrangement?.sections || [];
    const roadmap = sections.map((s) => `${s.name} ${s.repeat || 1}x`).join(" → ");
    const bpm = Math.round(Number(entry.session?.analysis?.bpm) || 0);

    const row = document.createElement("div");
    row.className = "saved-row";
    row.innerHTML = `
      <div class="saved-row-main">
        <div class="saved-row-top">
          <span class="saved-event-badge">${escapeHtml(entry.eventName)}</span>
          <span class="saved-date-text mono num">${escapeHtml(formatIndonesianDate(entry.eventDate))}</span>
          <span class="status-pill status-neutral mono">Do = ${escapeHtml(entry.activeKey)}</span>
          ${bpm ? `<span class="saved-date-text mono num">${bpm} BPM</span>` : ""}
        </div>
        <h3 class="saved-song-title">${escapeHtml(entry.songTitle)}</h3>
        <div class="saved-meta-line">
          ${entry.setlistNote ? `<strong>${escapeHtml(entry.setlistNote)}</strong> · ` : ""}
          ${roadmap ? escapeHtml(roadmap) : "Belum ada bagian lagu"}
        </div>
      </div>
      <div class="saved-row-actions">
        ${entry.videoId ? `<button type="button" class="btn btn-secondary btn-sm" data-action="preview-audio">Intro 15 dtk</button>` : ""}
        <button type="button" class="btn btn-primary btn-sm" data-action="open">Buka</button>
        <button type="button" class="btn btn-secondary btn-sm" data-action="copy">Salin ke Acara Lain</button>
        <button type="button" class="btn btn-danger-text btn-sm" data-action="delete">Hapus</button>
      </div>
    `;

    row.querySelector('[data-action="preview-audio"]')?.addEventListener("click", () => {
      state.pendingAutoPlayClip = {
        startSec: 0,
        durationSec: 15,
        label: `Intro (${entry.songTitle})`,
        clipId: "intro15",
      };
      mountYouTubePlayer(entry.videoId);
      showToast(`Memutar 15 detik awal: ${entry.songTitle}`);
    });
    row.querySelector('[data-action="open"]').addEventListener("click", () => {
      openSavedEntry(entry);
    });
    row.querySelector('[data-action="copy"]').addEventListener("click", () => {
      openSavedEntry(entry);
      openSaveEventDialog(true);
    });
    row.querySelector('[data-action="delete"]').addEventListener("click", () => {
      state.savedLibrary = deleteSavedEntry(state.savedLibrary, entry.id);
      persistSavedLibrary(state.savedLibrary);
      if (state.activeSavedEntry?.id === entry.id) {
        state.activeSavedEntry = null;
        updateSongHeaderBlock();
      }
      renderSavedLibraryUI();
      showToast(`"${entry.songTitle}" dihapus dari daftar tersimpan.`);
    });

    els.savedLibraryList.appendChild(row);
  }
}

function openSavedEntry(entry) {
  if (!entry || !entry.session) {
    showToast("Data lagu pada entri ini kosong.");
    return;
  }
  const clonedSession = deepClone(entry.session);
  clonedSession.video.title = entry.songTitle || clonedSession.video.title;
  loadSession(clonedSession, {
    savedMeta: {
      id: entry.id,
      eventName: entry.eventName,
      eventDate: entry.eventDate,
      setlistNote: entry.setlistNote,
    },
    semitones: entry.semitones,
    targetKeyOverride: entry.targetKeyOverride,
    chordMode: entry.chordMode,
    chordProText: entry.chordProText,
    skipLocalRestore: true,
  });
  switchTab("lyrics");
  showToast(`Dibuka: ${entry.songTitle} (${entry.eventName})`);
}

function openSaveEventDialog(forceCopy = false) {
  if (!state.session) {
    showToast("Muat lagu terlebih dahulu sebelum menyimpan.");
    return;
  }
  els.saveEventKeyMeta.textContent = `Do = ${getActiveKey()} · ${Math.round(state.session.analysis?.bpm || 0)} BPM`;
  els.saveEventName.value = state.activeSavedEntry?.eventName || "";
  els.saveEventDate.value = state.activeSavedEntry?.eventDate || todayIsoDate();
  els.saveSongTitle.value = state.session.video?.title || "";
  els.saveSetlistNote.value = state.activeSavedEntry?.setlistNote || "";

  const isUpdating = Boolean(state.activeSavedEntry);
  els.saveAsCopyRow.hidden = !isUpdating;
  els.saveAsCopyCheckbox.checked = forceCopy;

  if (typeof els.saveEventDialog.showModal === "function") {
    els.saveEventDialog.showModal();
  } else {
    els.saveEventDialog.setAttribute("open", "true");
  }
  els.saveEventName.focus();
}

function closeSaveEventDialog() {
  if (typeof els.saveEventDialog.close === "function") {
    els.saveEventDialog.close();
  } else {
    els.saveEventDialog.removeAttribute("open");
  }
}

function handleSaveEventSubmit(e) {
  e.preventDefault();
  if (!state.session) return;

  const eventName = els.saveEventName.value.trim();
  const eventDate = els.saveEventDate.value.trim();
  const songTitle = els.saveSongTitle.value.trim() || state.session.video?.title || "Tanpa Judul";
  const setlistNote = els.saveSetlistNote.value.trim();
  if (!eventName) return;

  const saveAsNew = !state.activeSavedEntry || els.saveAsCopyCheckbox.checked;
  const entryId = saveAsNew ? generateEntryId() : state.activeSavedEntry.id;

  const snapshotSession = deepClone(state.session);
  snapshotSession.video.title = songTitle;

  const { entries, saved } = upsertSavedEntry(state.savedLibrary, {
    id: entryId,
    eventName,
    eventDate,
    setlistNote,
    songTitle,
    videoId: snapshotSession.video?.video_id || "",
    activeKey: getActiveKey(),
    semitones: state.semitones,
    targetKeyOverride: state.targetKeyOverride,
    chordMode: state.chordMode,
    chordProText: els.chordproTextarea.value || "",
    session: snapshotSession,
  });

  state.savedLibrary = entries;
  persistSavedLibrary(entries);
  state.session.video.title = songTitle;
  state.activeSavedEntry = {
    id: saved.id,
    eventName: saved.eventName,
    eventDate: saved.eventDate,
    setlistNote: saved.setlistNote,
  };

  updateSongHeaderBlock();
  renderSavedLibraryUI();
  closeSaveEventDialog();
  showToast(`Tersimpan untuk "${eventName}" (${formatIndonesianDate(eventDate)}).`);
}

function exportLibraryJsonFile() {
  if (!state.savedLibrary.length) {
    showToast("Belum ada data tersimpan untuk di-export.");
    return;
  }
  const payload = {
    app: "yt-chord-arranger",
    version: 1,
    exportedAt: new Date().toISOString(),
    entries: state.savedLibrary,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: "application/json;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `arranger-setlist-backup-${todayIsoDate()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast(`Backup ${state.savedLibrary.length} lagu berhasil diunduh.`);
}

async function handleImportLibraryFile(file) {
  if (!file) return;
  try {
    const text = await file.text();
    const { entries, importedCount } = mergeImportedBackup(state.savedLibrary, text);
    state.savedLibrary = entries;
    persistSavedLibrary(entries);
    renderSavedLibraryUI();
    showToast(`${importedCount} aransemen berhasil diimpor.`);
  } catch (err) {
    showToast(`Gagal mengimpor backup: ${err.message}`);
  } finally {
    els.importLibraryFile.value = "";
  }
}

/* ---------- Event Wiring ---------- */

function wireEvents() {
  els.analyzeForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const url = els.ytUrlInput.value.trim();
    if (!url) return;
    startYoutubeAnalysis(url, els.useCacheCheckbox.checked);
  });

  els.loadSampleBtn.addEventListener("click", () => {
    loadSampleSession(false);
  });

  els.transposeDownBtn.addEventListener("click", () => {
    state.semitones -= 1;
    state.targetKeyOverride = null;
    renderTransposedViews();
  });

  els.transposeUpBtn.addEventListener("click", () => {
    state.semitones += 1;
    state.targetKeyOverride = null;
    renderTransposedViews();
  });

  els.targetKeySelect.addEventListener("change", () => {
    const chosenKey = els.targetKeySelect.value;
    if (!chosenKey) return;
    state.targetKeyOverride = chosenKey;
    state.semitones = semitonesBetweenKeys(getSourceKey(), chosenKey);
    renderTransposedViews();
  });

  els.transposeResetBtn.addEventListener("click", () => {
    state.semitones = 0;
    state.targetKeyOverride = null;
    renderTransposedViews();
  });

  [els.modeOriginalBtn, els.modeReharmBtn].forEach((btn) => {
    btn.addEventListener("click", () => {
      setChordMode(btn.dataset.mode);
    });
  });

  [els.leadModeOriginalBtn, els.leadModeReharmBtn].forEach((btn) => {
    btn?.addEventListener("click", () => {
      setChordMode(btn.dataset.chordMode);
    });
  });

  els.toggleLyricsVisibilityBtn?.addEventListener("click", () => {
    state.showLyrics = !state.showLyrics;
    els.toggleLyricsVisibilityBtn.setAttribute("aria-pressed", String(state.showLyrics));
    els.toggleLyricsVisibilityBtn.classList.toggle("is-active-toggle", state.showLyrics);
    els.toggleLyricsVisibilityBtn.textContent = state.showLyrics ? "Lirik: ON" : "Lirik: OFF";
    renderChordProPreview();
  });

  els.leadAddSectionBtn?.addEventListener("click", () => {
    els.leadAddSectionForm.hidden = !els.leadAddSectionForm.hidden;
    if (!els.leadAddSectionForm.hidden) {
      els.leadSectionName.value = "";
      els.leadSectionName.focus();
    }
  });

  els.leadCancelAddBtn?.addEventListener("click", () => {
    els.leadAddSectionForm.hidden = true;
  });

  els.leadAddSectionForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!state.session) return;
    const preset = els.leadSectionPreset.value || "Chorus";
    const customName = els.leadSectionName.value.trim();
    const repeat = Math.max(1, Math.min(8, Number(els.leadSectionRepeat.value) || 1));
    const sections = state.session.arrangement.sections;
    const lastSec = sections[sections.length - 1];
    const startSec = lastSec ? lastSec.end_sec : 0;
    const baseRoot = getSourceKey().split(" ")[0] || "C";
    const name = customName || preset;

    sections.push({
      name,
      repeat,
      start_sec: round2(startSec),
      end_sec: round2(startSec + 12.8),
      bars: [
        { start_sec: round2(startSec), end_sec: round2(startSec + 3.2), chord: baseRoot, reharm_chord: `${baseRoot}add9`, note: "", not_angka: "", lyric: "" },
        { start_sec: round2(startSec + 3.2), end_sec: round2(startSec + 6.4), chord: baseRoot, reharm_chord: `${baseRoot}add9`, note: "", not_angka: "", lyric: "" },
        { start_sec: round2(startSec + 6.4), end_sec: round2(startSec + 9.6), chord: baseRoot, reharm_chord: `${baseRoot}add9`, note: "", not_angka: "", lyric: "" },
        { start_sec: round2(startSec + 9.6), end_sec: round2(startSec + 12.8), chord: baseRoot, reharm_chord: `${baseRoot}add9`, note: "", not_angka: "", lyric: "" },
      ],
    });
    saveCustomSections();
    els.leadAddSectionForm.hidden = true;
    const existingText = (els.chordproTextarea.value || "").trim();
    const appended = `{c: ${name} (${repeat}x)}\n| [${baseRoot}]ketik lirik bar 1 | [${baseRoot}]ketik lirik bar 2 | [${baseRoot}]ketik lirik bar 3 | [${baseRoot}]ketik lirik bar 4 |`;
    els.chordproTextarea.value = existingText ? `${existingText}\n\n${appended}` : appended;
    saveLocalChordPro();
    renderTransposedViews();
    showToast(`Bagian "${name}" (${repeat}x) ditambahkan.`);
  });

  els.leadResetRepeatsBtn?.addEventListener("click", () => {
    els.resetEditsBtn.click();
  });

  els.toggleEditModeBtn.addEventListener("click", () => {
    state.editMode = !state.editMode;
    els.toggleEditModeBtn.setAttribute("aria-pressed", String(state.editMode));
    els.toggleEditModeBtn.classList.toggle("is-active-toggle", state.editMode);
    els.toggleEditModeBtn.textContent = state.editMode ? "Selesai Edit" : "Edit Chord & Struktur";
    renderChordGrid();
  });

  els.openAddSectionBtn.addEventListener("click", () => {
    els.addSectionForm.hidden = !els.addSectionForm.hidden;
    if (!els.addSectionForm.hidden) {
      els.newSectionName.value = "";
      els.newSectionName.focus();
    }
  });

  els.cancelAddSectionBtn.addEventListener("click", () => {
    els.addSectionForm.hidden = true;
  });

  els.addSectionForm.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!state.session) return;
    const preset = els.newSectionPreset.value || "Chorus";
    const customName = els.newSectionName.value.trim();
    const repeat = Math.max(1, Math.min(8, Number(els.newSectionRepeat.value) || 1));
    const sections = state.session.arrangement.sections;
    const lastSec = sections[sections.length - 1];
    const startSec = lastSec ? lastSec.end_sec : 0;
    const baseRoot = getSourceKey().split(" ")[0] || "C";

    sections.push({
      name: customName || preset,
      repeat,
      start_sec: round2(startSec),
      end_sec: round2(startSec + 12.8),
      bars: [
        { start_sec: round2(startSec), end_sec: round2(startSec + 3.2), chord: baseRoot, reharm_chord: `${baseRoot}add9`, note: "", not_angka: "" },
        { start_sec: round2(startSec + 3.2), end_sec: round2(startSec + 6.4), chord: baseRoot, reharm_chord: `${baseRoot}add9`, note: "", not_angka: "" },
        { start_sec: round2(startSec + 6.4), end_sec: round2(startSec + 9.6), chord: baseRoot, reharm_chord: `${baseRoot}add9`, note: "", not_angka: "" },
        { start_sec: round2(startSec + 9.6), end_sec: round2(startSec + 12.8), chord: baseRoot, reharm_chord: `${baseRoot}add9`, note: "", not_angka: "" },
      ],
    });
    saveCustomSections();
    els.addSectionForm.hidden = true;
    renderTransposedViews();
    showToast(`Bagian "${customName || preset}" (${repeat}x) ditambahkan.`);
  });

  els.resetEditsBtn.addEventListener("click", () => {
    if (!state.session || !state.originalSectionsSnapshot) return;
    state.session.arrangement.sections = deepClone(state.originalSectionsSnapshot);
    state.hasCustomEdits = false;
    els.resetEditsBtn.hidden = true;
    if (els.leadResetRepeatsBtn) els.leadResetRepeatsBtn.hidden = true;
    try {
      localStorage.removeItem(getCustomSectionsStorageKey());
    } catch {
      // Ignore
    }
    renderTransposedViews();
    showToast("Edit chord & struktur dikembalikan ke awal.");
  });

  els.editBarNotAngka.addEventListener("input", updateBarDialogNaPreview);
  els.barEditorForm.addEventListener("submit", (e) => {
    e.preventDefault();
    saveBarEditorChanges();
  });
  els.deleteBarBtn.addEventListener("click", deleteEditingBar);
  els.cancelBarDialogBtn.addEventListener("click", closeBarEditor);

  els.showBarNotesCheckbox.addEventListener("change", () => {
    state.showBarNotes = els.showBarNotesCheckbox.checked;
    renderChordGrid();
  });

  els.autoscrollCheckbox.addEventListener("change", () => {
    state.autoScroll = els.autoscrollCheckbox.checked;
  });

  document.querySelectorAll(".tab-btn").forEach((tabBtn) => {
    tabBtn.addEventListener("click", () => {
      switchTab(tabBtn.dataset.tab);
    });
  });

  els.openBridgeBtn?.addEventListener("click", () => {
    switchTab("bridge");
  });

  els.copyAiPromptBtn?.addEventListener("click", async () => {
    const promptText = els.bridgePromptTextarea?.value || "";
    if (!promptText) {
      showToast("Belum ada data harmonik untuk disalin.");
      return;
    }
    try {
      await navigator.clipboard.writeText(promptText);
      showToast("Prompt harmonik (tanpa lirik) disalin. Tempel di Antigravity atau Claude.");
    } catch {
      els.bridgePromptTextarea.select();
      showToast("Pilih teks prompt lalu tekan Ctrl+C.");
    }
  });

  els.applyAiJsonBtn?.addEventListener("click", applyPastedAiJson);

  els.resetBridgeBtn?.addEventListener("click", () => {
    try {
      localStorage.removeItem(getArrangementStorageKey());
    } catch {
      // Ignore
    }
    if (els.bridgeJsonInput) els.bridgeJsonInput.value = "";
    if (els.bridgeStatusText) {
      els.bridgeStatusText.textContent =
        "Aransemen tersimpan dihapus. Muat ulang analisis untuk kembali ke default.";
    }
    showToast("Cache aransemen AI dihapus.");
  });

  // Audio-Only vs Video toggle + Quick Intro / Verse Recall clips
  els.toggleVideoModeBtn?.addEventListener("click", () => {
    state.videoVisible = !state.videoVisible;
    els.playerViewport.classList.toggle("is-audio-only", !state.videoVisible);
    els.toggleVideoModeBtn.setAttribute("aria-pressed", String(state.videoVisible));
    els.toggleVideoModeBtn.textContent = state.videoVisible ? "Mode Audio Saja" : "Tampilkan Video";
  });

  els.clipIntro15Btn?.addEventListener("click", () => {
    playAudioClip(0, 15, "Intro 15 dtk", "intro15");
  });

  els.clipIntro30Btn?.addEventListener("click", () => {
    playAudioClip(0, 30, "Intro + Bait 30 dtk", "intro30");
  });

  els.clipVerseBtn?.addEventListener("click", () => {
    const startSec = getFirstVerseStartSec();
    playAudioClip(startSec, 20, "Bait 1", "verse20");
  });

  els.clipStopBtn?.addEventListener("click", stopAudioPlayback);

  els.audioScrubber?.addEventListener("click", (e) => {
    if (!state.session?.video?.video_id) return;
    const rect = els.audioScrubber.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const duration =
      Number(state.ytPlayer?.getDuration?.()) ||
      Number(state.session?.video?.duration) ||
      0;
    if (duration > 0) {
      clearActiveClipState();
      seekToTime(ratio * duration, true);
    }
  });

  els.playerPlayBtn.addEventListener("click", () => {
    if (!state.ytPlayer || typeof state.ytPlayer.getPlayerState !== "function") return;
    clearActiveClipState();
    if (state.ytPlayer.getPlayerState() === window.YT.PlayerState.PLAYING) {
      state.ytPlayer.pauseVideo();
      els.audioStatusText.textContent = "Audio dijeda.";
    } else {
      state.ytPlayer.playVideo();
      els.audioStatusText.textContent = "Memutar audio penuh...";
    }
  });

  els.playerBackBtn.addEventListener("click", () => {
    if (!state.ytPlayer || typeof state.ytPlayer.getCurrentTime !== "function") return;
    clearActiveClipState();
    seekToTime(state.ytPlayer.getCurrentTime() - 5, true);
  });

  els.playerFwdBtn.addEventListener("click", () => {
    if (!state.ytPlayer || typeof state.ytPlayer.getCurrentTime !== "function") return;
    clearActiveClipState();
    seekToTime(state.ytPlayer.getCurrentTime() + 5, true);
  });

  els.lyricsSearchForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    const q = els.lyricsSearchInput?.value.trim() || state.session?.video?.title || "";
    autoFetchLyricsForSession(q, false);
  });

  els.applyQuickLyricsBtn?.addEventListener("click", () => {
    applyRawPastedLyrics(els.quickPasteLyricsInput?.value || "");
  });

  els.pasteClipboardLyricsBtn?.addEventListener("click", async () => {
    try {
      const clipText = await navigator.clipboard.readText();
      if (!clipText || !clipText.trim()) {
        showToast("Clipboard kosong. Salin lirik dari deskripsi YouTube terlebih dahulu.");
        return;
      }
      if (els.quickPasteLyricsInput) els.quickPasteLyricsInput.value = clipText;
      applyRawPastedLyrics(clipText);
    } catch {
      els.quickPasteLyricsInput?.focus();
      showToast("Tekan Ctrl+V di kotak tempel lalu klik Susun Chord di Atas Lirik.");
    }
  });

  els.toggleLyricsEditorBtn?.addEventListener("click", () => {
    state.lyricsEditorOpen = !state.lyricsEditorOpen;
    els.chordproEditorPanel.hidden = !state.lyricsEditorOpen;
    els.chordproSplitLayout.classList.toggle("is-reader-only", !state.lyricsEditorOpen);
    els.toggleLyricsEditorBtn.setAttribute("aria-pressed", String(state.lyricsEditorOpen));
    els.toggleLyricsEditorBtn.textContent = state.lyricsEditorOpen
      ? "Sembunyikan Editor"
      : "Edit Lirik & Not Angka";
  });

  els.showBeatsCheckbox?.addEventListener("change", () => {
    state.showBeatBars = els.showBeatsCheckbox.checked;
    renderChordProPreview();
  });

  els.naKeypad?.addEventListener("click", (e) => {
    const keyBtn = e.target.closest(".na-key");
    if (!keyBtn) return;
    const text = keyBtn.dataset.insert || "";
    insertAtCursor(els.chordproTextarea, text);
  });

  els.chordproTextarea.addEventListener("input", () => {
    saveLocalChordPro();
    renderChordProPreview();
  });

  els.seedChordproBtn.addEventListener("click", seedChordProFromGrid);

  els.clearChordproBtn.addEventListener("click", () => {
    els.chordproTextarea.value = "";
    saveLocalChordPro();
    renderChordProPreview();
    showToast("Lirik & not angka lokal dibersihkan.");
  });

  els.copySheetBtn.addEventListener("click", async () => {
    const text = buildPlainTextSheet();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      showToast("Chord sheet disalin ke clipboard.");
    } catch {
      showToast("Gagal menyalin otomatis. Gunakan Cetak / PDF.");
    }
  });

  els.exportPdfBtn.addEventListener("click", handleExportCurrentPdf);

  els.printSheetBtn.addEventListener("click", () => {
    buildPrintSheet();
    window.print();
  });

  // Save Event & Date + Saved Setlist Library events
  els.openSaveDialogBtn.addEventListener("click", () => openSaveEventDialog(false));
  els.savedTabNewBtn?.addEventListener("click", () => openSaveEventDialog(false));
  els.exportSetlistPdfBtn?.addEventListener("click", handleExportSetlistPdf);
  els.saveEventForm?.addEventListener("submit", handleSaveEventSubmit);
  els.cancelSaveDialogBtn?.addEventListener("click", closeSaveEventDialog);
  els.savedSearchInput?.addEventListener("input", renderSavedLibraryUI);
  els.savedEventFilter?.addEventListener("change", renderSavedLibraryUI);
  els.exportLibraryBtn?.addEventListener("click", exportLibraryJsonFile);
  els.importLibraryBtn?.addEventListener("click", () => els.importLibraryFile?.click());
  els.importLibraryFile?.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (file) handleImportLibraryFile(file);
  });
}

/* ---------- Bootstrap ---------- */

hydrateNotAngkaKeypad();
refreshSavedLibraryState();
loadYouTubeIframeAPI();
wireEvents();
checkBackendHealth().then(() => {
  loadSampleSession(true);
});
