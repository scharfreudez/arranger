"""Modular audio-to-chord, BPM, key, and beat-grid analyzer.

Architecture:
- Defines a pluggable `ChordDetectorBackend` interface.
- Checks for optional heavyweight backends (demucs/madmom) first, then automatically
  falls back to the stable local `LibrosaHarmonicChromaDetector` pipeline:
  HPSS (harmonic-percussive separation) + high-res CQT chroma + bass-register CQT
  + Krumhansl-Schmuckler key estimation + Viterbi-smoothed chord template matching
  (major, minor, 7th, maj7, m7, sus4, sus2, dim, m7b5, and slash chords).
"""

from __future__ import annotations

import importlib.util
import logging
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Optional

import librosa
import numpy as np

logger = logging.getLogger("yt_chord_arranger.analyzer")

SHARP_NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
FLAT_NOTES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"]

# Keys that conventionally use flat accidentals
FLAT_KEYS = {
    "F major",
    "Bb major",
    "Eb major",
    "Ab major",
    "Db major",
    "Gb major",
    "D minor",
    "G minor",
    "C minor",
    "F minor",
    "Bb minor",
    "Eb minor",
}

# Krumhansl-Schmuckler pitch-class key profiles
KS_MAJOR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
KS_MINOR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])

# Chord quality intervals and slight complexity penalties so clean triads win ties
CHORD_TEMPLATES: list[tuple[str, tuple[int, ...], float]] = [
    ("", (0, 4, 7), 0.00),
    ("m", (0, 3, 7), 0.00),
    ("7", (0, 4, 7, 10), 0.045),
    ("maj7", (0, 4, 7, 11), 0.055),
    ("m7", (0, 3, 7, 10), 0.040),
    ("sus4", (0, 5, 7), 0.055),
    ("sus2", (0, 2, 7), 0.065),
    ("dim", (0, 3, 6), 0.075),
    ("m7b5", (0, 3, 6, 10), 0.085),
]


@dataclass
class ChordEvent:
    start_sec: float
    end_sec: float
    chord: str
    bar: int
    beat: int
    confidence: float


@dataclass
class AnalysisResult:
    bpm: float
    detected_key: str
    time_signature: str
    duration_sec: float
    detector_backend: str
    chord_timeline: list[ChordEvent] = field(default_factory=list)
    beat_times: list[float] = field(default_factory=list)

    def to_ai_payload(self) -> dict:
        """Strictly strip everything down to harmonic timeline fields (Zero Lyrics Rule)."""
        return {
            "bpm": round(self.bpm, 1),
            "detected_key": self.detected_key,
            "time_signature": self.time_signature,
            "chord_timeline": [
                {
                    "start_sec": round(ev.start_sec, 2),
                    "end_sec": round(ev.end_sec, 2),
                    "chord": ev.chord,
                }
                for ev in self.chord_timeline
            ],
        }


class ChordDetectorBackend(ABC):
    name: str = "base"

    @classmethod
    @abstractmethod
    def is_available(cls) -> bool:
        raise NotImplementedError

    @abstractmethod
    def analyze(
        self,
        audio_path: Path,
        progress_cb: Optional[Callable[[str, int], None]] = None,
    ) -> AnalysisResult:
        raise NotImplementedError


def _build_template_matrix() -> tuple[np.ndarray, list[tuple[int, str, tuple[int, ...]]], np.ndarray]:
    """Build normalized 12-pitch-class chord template matrix (N_chords x 12)."""
    rows = []
    meta: list[tuple[int, str, tuple[int, ...]]] = []
    penalties = []

    for root in range(12):
        for quality, intervals, penalty in CHORD_TEMPLATES:
            vec = np.zeros(12, dtype=np.float32)
            for idx, interval in enumerate(intervals):
                weight = 1.0 if idx == 0 else (0.9 if idx == 1 else (0.85 if idx == 2 else 0.7))
                vec[(root + interval) % 12] = weight
            norm = np.linalg.norm(vec)
            if norm > 0:
                vec /= norm
            rows.append(vec)
            meta.append((root, quality, intervals))
            penalties.append(penalty)

    return np.vstack(rows), meta, np.array(penalties, dtype=np.float32)


def _estimate_key(chroma_mean: np.ndarray) -> tuple[str, int, bool]:
    """Estimate musical key using Krumhansl-Schmuckler correlation.

    Returns:
        (key_label, tonic_pc, is_minor)
    """
    best_corr = -2.0
    best_tonic = 0
    best_is_minor = False

    c_centered = chroma_mean - np.mean(chroma_mean)
    c_norm = np.linalg.norm(c_centered)
    if c_norm < 1e-8:
        return "C major", 0, False

    for tonic in range(12):
        for is_minor, profile in ((False, KS_MAJOR), (True, KS_MINOR)):
            rotated = np.roll(profile, tonic)
            p_centered = rotated - np.mean(rotated)
            corr = float(np.dot(c_centered, p_centered) / (c_norm * np.linalg.norm(p_centered)))
            if corr > best_corr:
                best_corr = corr
                best_tonic = tonic
                best_is_minor = is_minor

    # Choose canonical spelling for key name
    flat_major_pcs = {5, 10, 3, 8, 1, 6}  # F, Bb, Eb, Ab, Db, Gb
    flat_minor_pcs = {2, 7, 0, 5, 10, 3}  # D, G, C, F, Bb, Eb
    use_flat = best_tonic in (flat_minor_pcs if best_is_minor else flat_major_pcs)
    note_names = FLAT_NOTES if use_flat else SHARP_NOTES
    mode = "minor" if best_is_minor else "major"
    return f"{note_names[best_tonic]} {mode}", best_tonic, best_is_minor


def _diatonic_bonus_vector(
    meta: list[tuple[int, str, tuple[int, ...]]],
    tonic: int,
    is_minor: bool,
) -> np.ndarray:
    """Reward chords whose notes lie inside the detected diatonic scale."""
    scale_intervals = (0, 2, 3, 5, 7, 8, 10) if is_minor else (0, 2, 4, 5, 7, 9, 11)
    scale_pcs = {(tonic + i) % 12 for i in scale_intervals}
    # Harmonic minor leading tone for dominant V in minor keys
    if is_minor:
        scale_pcs.add((tonic + 11) % 12)

    bonus = np.zeros(len(meta), dtype=np.float32)
    for idx, (root, _quality, intervals) in enumerate(meta):
        chord_pcs = {(root + i) % 12 for i in intervals}
        in_scale_ratio = sum(1 for pc in chord_pcs if pc in scale_pcs) / len(chord_pcs)
        if in_scale_ratio == 1.0:
            bonus[idx] = 0.055
        elif in_scale_ratio >= 0.75:
            bonus[idx] = 0.015
    return bonus


def _viterbi_smooth(scores: np.ndarray, stay_bonus: float = 0.14) -> np.ndarray:
    """Decode most probable chord sequence with a transition preference for harmonic continuity."""
    n_frames, n_states = scores.shape
    if n_frames == 0:
        return np.array([], dtype=np.int32)

    dp = np.zeros((n_frames, n_states), dtype=np.float32)
    back = np.zeros((n_frames, n_states), dtype=np.int32)
    dp[0] = scores[0]

    for t in range(1, n_frames):
        prev = dp[t - 1]
        best_prev_idx = int(np.argmax(prev))
        best_prev_val = float(prev[best_prev_idx])

        # Default transition comes from overall best previous state
        dp[t] = best_prev_val + scores[t]
        back[t] = best_prev_idx

        # Compare against staying on the same chord state
        stay_vals = prev + stay_bonus + scores[t]
        better_stay = stay_vals > dp[t]
        dp[t, better_stay] = stay_vals[better_stay]
        back[t, better_stay] = np.where(better_stay)[0]

    path = np.zeros(n_frames, dtype=np.int32)
    path[-1] = int(np.argmax(dp[-1]))
    for t in range(n_frames - 2, -1, -1):
        path[t] = back[t + 1, path[t + 1]]
    return path


def _normalize_bpm(raw_bpm: float) -> float:
    """Normalize detected tempo into a practical musical range (60-175 BPM)."""
    if raw_bpm <= 0 or np.isnan(raw_bpm):
        return 100.0
    bpm = float(raw_bpm)
    while bpm < 60.0:
        bpm *= 2.0
    while bpm > 175.0:
        bpm /= 2.0
    return round(bpm, 1)


def _estimate_time_signature(onset_env: np.ndarray, beat_frames: np.ndarray) -> str:
    """Lightweight 4/4 vs 3/4 meter check via downbeat onset energy periodicity."""
    if len(beat_frames) < 16:
        return "4/4"
    beat_strengths = onset_env[np.clip(beat_frames, 0, len(onset_env) - 1)]
    if np.std(beat_strengths) < 1e-6:
        return "4/4"

    # Compare autocorrelation at lag 3 vs lag 4
    norm = beat_strengths - np.mean(beat_strengths)
    lag3 = float(np.dot(norm[:-3], norm[3:]) / len(norm[:-3]))
    lag4 = float(np.dot(norm[:-4], norm[4:]) / len(norm[:-4]))
    if lag3 > lag4 * 1.25 and lag3 > 0:
        return "3/4"
    return "4/4"


class LibrosaHarmonicChromaDetector(ChordDetectorBackend):
    """Stable local chord detector using librosa HPSS + CQT chroma + slash-bass matching."""

    name = "librosa-hpss-chroma"

    @classmethod
    def is_available(cls) -> bool:
        return importlib.util.find_spec("librosa") is not None

    def analyze(
        self,
        audio_path: Path,
        progress_cb: Optional[Callable[[str, int], None]] = None,
    ) -> AnalysisResult:
        if progress_cb:
            progress_cb("Memuat audio & memisahkan komponen harmonik (HPSS)", 38)

        sr = 22050
        y, sr = librosa.load(str(audio_path), sr=sr, mono=True)
        duration_sec = float(len(y) / sr) if len(y) else 0.0
        if duration_sec < 1.0:
            raise ValueError("Audio terlalu pendek untuk dianalisis (< 1 detik).")

        # Separate harmonic instruments (piano/guitar/keys) from percussion
        y_harm, y_perc = librosa.effects.hpss(y, margin=2.0)

        if progress_cb:
            progress_cb("Mendeteksi BPM, beat grid, dan tanda birama", 52)

        hop_length = 512
        onset_env = librosa.onset.onset_strength(y=y_perc, sr=sr, hop_length=hop_length)
        tempo_raw, beat_frames = librosa.beat.beat_track(
            onset_envelope=onset_env,
            sr=sr,
            hop_length=hop_length,
            trim=False,
        )
        bpm = _normalize_bpm(float(np.atleast_1d(tempo_raw)[0]))
        time_signature = _estimate_time_signature(onset_env, beat_frames)
        beats_per_bar = 3 if time_signature == "3/4" else 4

        # Fallback uniform beat grid if beat tracking yields very few beats
        if len(beat_frames) < 4:
            beat_interval = 60.0 / bpm
            beat_times = np.arange(0.0, duration_sec, beat_interval)
            beat_frames = librosa.time_to_frames(beat_times, sr=sr, hop_length=hop_length)
        else:
            beat_times = librosa.frames_to_time(beat_frames, sr=sr, hop_length=hop_length)

        if progress_cb:
            progress_cb("Mengekstrak chroma harmonik & register bass (slash chord)", 65)

        chroma_full = librosa.feature.chroma_cqt(
            y=y_harm,
            sr=sr,
            hop_length=hop_length,
            bins_per_octave=36,
            n_octaves=6,
        )
        chroma_bass = librosa.feature.chroma_cqt(
            y=y_harm,
            sr=sr,
            hop_length=hop_length,
            fmin=librosa.note_to_hz("C2"),
            n_octaves=2,
            bins_per_octave=36,
        )

        # Global key detection
        global_chroma = np.mean(chroma_full, axis=1)
        detected_key, tonic_pc, is_minor = _estimate_key(global_chroma)
        note_names = FLAT_NOTES if detected_key in FLAT_KEYS else SHARP_NOTES

        # Sync chroma to half-bar (every 2 beats for 4/4, or every beat for 3/4) for clean musical grid
        step_beats = 2 if beats_per_bar == 4 else 1
        seg_beat_indices = list(range(0, len(beat_frames), step_beats))
        seg_frames = beat_frames[seg_beat_indices]
        seg_times = beat_times[seg_beat_indices]

        # Build sync boundaries spanning the full song
        sync_bounds = librosa.util.fix_frames(seg_frames, x_min=0, x_max=chroma_full.shape[1])
        chroma_sync = librosa.util.sync(chroma_full, sync_bounds, aggregate=np.median)
        bass_sync = librosa.util.sync(chroma_bass, sync_bounds, aggregate=np.median)
        bound_times = librosa.frames_to_time(sync_bounds, sr=sr, hop_length=hop_length)
        bound_times[-1] = min(duration_sec, max(bound_times[-1], duration_sec))

        n_segs = chroma_sync.shape[1]
        if progress_cb:
            progress_cb("Mencocokkan template chord & menghaluskan transisi", 76)

        # Normalize each segment chroma vector
        norms = np.linalg.norm(chroma_sync, axis=0, keepdims=True)
        norms[norms < 1e-8] = 1.0
        chroma_norm = chroma_sync / norms

        template_matrix, meta, penalties = _build_template_matrix()
        diatonic_bonus = _diatonic_bonus_vector(meta, tonic_pc, is_minor)

        # Cosine similarity (n_segs x n_chords)
        raw_sim = chroma_norm.T @ template_matrix.T
        adjusted_scores = raw_sim - penalties[None, :] + diatonic_bonus[None, :]
        state_path = _viterbi_smooth(adjusted_scores, stay_bonus=0.09)

        # Build raw beat/segment chord labels with slash-chord detection
        raw_events: list[ChordEvent] = []
        energy_per_seg = np.mean(chroma_sync, axis=0)
        silence_threshold = float(np.percentile(energy_per_seg, 8)) * 0.35 if n_segs > 4 else 0.02

        for idx in range(n_segs):
            start_s = float(bound_times[idx])
            end_s = float(bound_times[idx + 1]) if idx + 1 < len(bound_times) else duration_sec
            if end_s - start_s < 0.08:
                continue

            beat_idx = idx * step_beats
            bar_num = (beat_idx // beats_per_bar) + 1
            beat_num = (beat_idx % beats_per_bar) + 1

            if float(energy_per_seg[idx]) < silence_threshold:
                chord_label = "N.C."
                conf = 0.2
            else:
                state_idx = int(state_path[idx])
                root_pc, quality, intervals = meta[state_idx]
                conf = float(np.clip(raw_sim[idx, state_idx], 0.0, 1.0))
                chord_label = f"{note_names[root_pc]}{quality}"

                # Detect slash bass note when bass register strongly emphasizes a non-root pitch
                bass_vec = bass_sync[:, idx]
                bass_sum = float(np.sum(bass_vec))
                if bass_sum > 1e-6:
                    bass_rel = bass_vec / np.max(bass_vec)
                    top_bass_pc = int(np.argmax(bass_vec))
                    root_bass_val = float(bass_rel[root_pc])
                    chord_tones = {(root_pc + iv) % 12 for iv in intervals}
                    # Accept inversion bass (3rd/5th) or clear dominant/passing bass step
                    is_inversion = top_bass_pc in chord_tones and top_bass_pc != root_pc
                    is_passing_bass = ((top_bass_pc - root_pc) % 12) in {2, 10, 11}
                    if top_bass_pc != root_pc and (is_inversion or is_passing_bass):
                        if root_bass_val < 0.72 and conf >= 0.58:
                            chord_label = f"{chord_label}/{note_names[top_bass_pc]}"

            raw_events.append(
                ChordEvent(
                    start_sec=round(start_s, 2),
                    end_sec=round(end_s, 2),
                    chord=chord_label,
                    bar=bar_num,
                    beat=beat_num,
                    confidence=round(conf, 2),
                )
            )

        # Merge consecutive identical chords while preserving bar boundaries up to 2 bars max
        merged: list[ChordEvent] = []
        max_merged_duration = (60.0 / bpm) * beats_per_bar * 2.0
        for ev in raw_events:
            if (
                merged
                and merged[-1].chord == ev.chord
                and (ev.end_sec - merged[-1].start_sec) <= max_merged_duration + 0.15
            ):
                prev = merged[-1]
                prev.end_sec = ev.end_sec
                prev.confidence = round((prev.confidence + ev.confidence) / 2.0, 2)
            else:
                merged.append(ev)

        logger.info(
            "[OK] Analisis selesai: bpm=%.1f key=%s meter=%s events=%d",
            bpm,
            detected_key,
            time_signature,
            len(merged),
        )
        return AnalysisResult(
            bpm=bpm,
            detected_key=detected_key,
            time_signature=time_signature,
            duration_sec=round(duration_sec, 2),
            detector_backend=self.name,
            chord_timeline=merged,
            beat_times=[round(float(t), 3) for t in beat_times[:512]],
        )


def get_active_detector() -> ChordDetectorBackend:
    """Return the highest-priority chord detector supported in the local environment."""
    # Optional heavy backends can be registered here in the future;
    # automatically falls back to librosa HPSS + chroma when demucs/madmom are absent.
    has_demucs = importlib.util.find_spec("demucs") is not None
    has_madmom = importlib.util.find_spec("madmom") is not None
    if has_demucs and has_madmom:
        logger.info("[INFO] demucs & madmom terdeteksi; menggunakan pipeline librosa stabil.")

    if LibrosaHarmonicChromaDetector.is_available():
        return LibrosaHarmonicChromaDetector()

    raise RuntimeError("Tidak ada backend detektor chord yang tersedia (librosa belum terinstal).")
