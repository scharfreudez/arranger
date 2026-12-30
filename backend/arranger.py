"""Harmony Cleaner & Keyboard/Band Arranger — 100% Free Local + Antigravity/Claude Chat Bridge.

CRITICAL ANTI-LYRIC-BLOCK RULE:
- NEVER accepts or includes lyrics text, song titles, or video metadata in AI payloads/prompts.
- The ONLY data allowed in `AIHarmonicInput` and in the copyable Antigravity/Claude prompt is:
  `bpm`, `detected_key`, `time_signature`, and `chord_timeline` (`start_sec`, `end_sec`, `chord`).
- Runs 100% FREE out-of-the-box with zero paid API keys required:
  1. Smart local diatonic cleaner + repeating-pattern sectioner + keyboard/band arranger.
  2. One-click copyable Zero-Lyrics prompt for Antigravity / Claude Chat + JSON importer in UI.
  3. Optional Anthropic API support only if user explicitly sets `ANTHROPIC_API_KEY` in `.env`.
"""

from __future__ import annotations

import json
import logging
import os
import re
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

logger = logging.getLogger("yt_chord_arranger.arranger")


class HarmonicChordPoint(BaseModel):
    """Strict minimal schema for a single chord timeline point."""

    model_config = ConfigDict(extra="forbid")

    start_sec: float
    end_sec: float
    chord: str


class AIHarmonicInput(BaseModel):
    """Strict whitelist payload for AI arrangement. Lyrics and titles are architecturally forbidden."""

    model_config = ConfigDict(extra="forbid")

    bpm: float = Field(..., gt=0)
    detected_key: str
    time_signature: str
    chord_timeline: list[HarmonicChordPoint]


CHAT_BRIDGE_INSTRUCTIONS = """Kamu adalah music director, keyboardist, dan arranger band profesional.
Di bawah ini HANYA terdapat data timeline harmonik murni (BPM, tangga nada, birama, dan daftar chord ber-timestamp) — TANPA lirik dan TANPA judul lagu.

Tugasmu:
1. Bersihkan noise deteksi audio agar progresi chord selaras secara harmonik dengan tangga nada lagu.
2. Bagi timeline menjadi bagian lagu logis (Intro, Verse 1, Pre-Chorus, Chorus, Verse 2, Bridge, Outro) berdasarkan pola pengulangan chord, sambil menjaga `start_sec` dan `end_sec` tetap akurat.
3. Untuk setiap bar, berikan `chord` (versi bersih) dan `reharm_chord` (versi reharmonisasi keyboard: add9, maj7, m9, sus4, slash bass).
4. Berikan saran aransemen konkret: `passing_chords`, `voicing_substitutions`, `modulation_options` (overtone), dan `medley_transitions`.
5. Balas HANYA dengan JSON valid (tanpa teks tambahan di luar blok JSON) memakai struktur persis berikut:

```json
{
  "cleaned_key": "G major",
  "harmony_notes": "Ringkasan harmonik singkat dalam Bahasa Indonesia.",
  "sections": [
    {
      "name": "Intro",
      "start_sec": 0.0,
      "end_sec": 12.8,
      "bars": [
        {
          "start_sec": 0.0,
          "end_sec": 3.2,
          "chord": "G",
          "reharm_chord": "Gadd9",
          "note": "Catatan singkat voicing keyboard (opsional)"
        }
      ]
    }
  ],
  "arrangement_suggestions": {
    "passing_chords": [
      {
        "location": "Verse -> Pre-Chorus",
        "original_transition": "C -> D",
        "suggested_passing": "C -> C#dim7 -> D/F#",
        "explanation": "Penjelasan singkat dalam Bahasa Indonesia."
      }
    ],
    "voicing_substitutions": [
      {
        "original": "G",
        "suggested": "Gadd9",
        "keyboard_voicing": "LH: G-D | RH: A-B-D-G",
        "context": "Konteks pemakaian di band/keyboard."
      }
    ],
    "modulation_options": [
      {
        "target_key": "A major",
        "semitone_shift": 2,
        "pivot_progression": "C/D -> D/E -> E7sus4 -> Aadd9",
        "placement_tip": "Kapan memicu overtone."
      }
    ],
    "medley_transitions": [
      {
        "target_feel": "Medley ke lagu bertempo sama",
        "bridge_progression": "Em7 -> D/F# -> G -> Asus4 -> A",
        "target_key_suggestion": "D major",
        "tip": "Tips transisi untuk pemain band."
      }
    ]
  }
}
```"""


def build_free_chat_prompt(payload: AIHarmonicInput) -> str:
    """Build a 100% Zero-Lyrics prompt ready to paste into Antigravity or Claude Chat."""
    validated = AIHarmonicInput.model_validate(payload)
    strict_json = json.dumps(validated.model_dump(), ensure_ascii=False, indent=2)
    return f"{CHAT_BRIDGE_INSTRUCTIONS}\n\nDATA HARMONIK MURNI (ZERO LYRICS):\n```json\n{strict_json}\n```"


def _extract_json_object(raw_text: str) -> dict[str, Any]:
    """Safely parse JSON even if wrapped in markdown code fences."""
    text = raw_text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
    start = text.find("{")
    end = text.rfind("}")
    if start == -1 or end == -1 or end <= start:
        raise ValueError("Teks tidak mengandung objek JSON valid.")
    return json.loads(text[start : end + 1])


def parse_and_validate_arrangement_json(raw_text: str, fallback_key: str = "C major") -> dict[str, Any]:
    """Parse pasted JSON from Antigravity / Claude Chat into a normalized arrangement dict."""
    parsed = _extract_json_object(raw_text)
    if not isinstance(parsed, dict):
        raise ValueError("JSON aransemen harus berupa objek.")

    sections = parsed.get("sections")
    if not isinstance(sections, list) or len(sections) == 0:
        raise ValueError("JSON harus memiliki array 'sections' yang tidak kosong.")

    normalized_sections = []
    for idx, sec in enumerate(sections):
        if not isinstance(sec, dict):
            continue
        bars = sec.get("bars") or []
        norm_bars = []
        for b in bars:
            if not isinstance(b, dict):
                continue
            chord = str(b.get("chord") or "N.C.").strip()
            reharm = str(b.get("reharm_chord") or chord).strip()
            norm_bars.append(
                {
                    "start_sec": round(float(b.get("start_sec", 0.0)), 2),
                    "end_sec": round(float(b.get("end_sec", 0.0)), 2),
                    "chord": chord,
                    "reharm_chord": reharm,
                    "note": str(b.get("note") or "").strip(),
                }
            )
        if not norm_bars:
            continue
        normalized_sections.append(
            {
                "name": str(sec.get("name") or f"Bagian {idx + 1}").strip(),
                "start_sec": round(float(sec.get("start_sec", norm_bars[0]["start_sec"])), 2),
                "end_sec": round(float(sec.get("end_sec", norm_bars[-1]["end_sec"])), 2),
                "bars": norm_bars,
            }
        )

    if not normalized_sections:
        raise ValueError("Tidak ada bar chord yang valid di dalam 'sections'.")

    sug = parsed.get("arrangement_suggestions") or {}
    return {
        "ai_mode": "antigravity_claude_chat",
        "ai_notice": None,
        "cleaned_key": str(parsed.get("cleaned_key") or fallback_key).strip(),
        "harmony_notes": str(parsed.get("harmony_notes") or "").strip(),
        "sections": normalized_sections,
        "arrangement_suggestions": {
            "passing_chords": list(sug.get("passing_chords") or []),
            "voicing_substitutions": list(sug.get("voicing_substitutions") or []),
            "modulation_options": list(sug.get("modulation_options") or []),
            "medley_transitions": list(sug.get("medley_transitions") or []),
        },
    }


def _reharm_chord_heuristic(chord: str) -> str:
    """Apply tasteful keyboard voicing enrichment locally."""
    if not chord or chord == "N.C.":
        return chord
    if "/" in chord:
        return chord
    if any(ext in chord for ext in ("maj7", "add9", "sus", "dim", "7", "9")):
        return chord
    if chord.endswith("m"):
        return f"{chord}7"
    return f"{chord}add9"


def _clean_short_glitch_chords(timeline: list[HarmonicChordPoint]) -> list[HarmonicChordPoint]:
    """Remove isolated ultra-short (<0.45s) audio glitch chords sandwiched by the same chord."""
    if len(timeline) < 3:
        return list(timeline)
    cleaned: list[HarmonicChordPoint] = []
    i = 0
    while i < len(timeline):
        cur = timeline[i]
        dur = cur.end_sec - cur.start_sec
        if (
            0 < i < len(timeline) - 1
            and dur < 0.45
            and cleaned
            and cleaned[-1].chord == timeline[i + 1].chord
        ):
            cleaned[-1] = HarmonicChordPoint(
                start_sec=cleaned[-1].start_sec,
                end_sec=timeline[i + 1].end_sec,
                chord=cleaned[-1].chord,
            )
            i += 2
            continue
        cleaned.append(cur)
        i += 1
    return cleaned


def _segment_sections_by_pattern(timeline: list[HarmonicChordPoint]) -> list[dict[str, Any]]:
    """Group cleaned chord timeline into 4-8 bar sections and label repeated progressions."""
    total = len(timeline)
    if total == 0:
        return []

    chunk_size = 4 if total <= 24 else 8
    raw_chunks = [timeline[i : i + chunk_size] for i in range(0, total, chunk_size)]

    # Identify repeating harmonic signatures to distinguish Verse vs Chorus
    signatures = [tuple(pt.chord for pt in ch[:4]) for ch in raw_chunks]
    sig_counts: dict[tuple[str, ...], int] = {}
    for sig in signatures:
        sig_counts[sig] = sig_counts.get(sig, 0) + 1

    most_common_sig = max(sig_counts.items(), key=lambda kv: kv[1])[0] if sig_counts else ()
    verse_num = 0
    chorus_num = 0
    sections = []

    for idx, chunk in enumerate(raw_chunks):
        sig = signatures[idx]
        if idx == 0 and len(raw_chunks) >= 3:
            name = "Intro"
        elif idx == len(raw_chunks) - 1 and len(raw_chunks) >= 4:
            name = "Outro"
        elif sig == most_common_sig and sig_counts.get(sig, 0) >= 2 and idx >= 2:
            chorus_num += 1
            name = f"Chorus {chorus_num}"
        elif idx == len(raw_chunks) - 2 and len(raw_chunks) >= 5 and sig != most_common_sig:
            name = "Bridge"
        else:
            verse_num += 1
            name = f"Verse {verse_num}"

        bars = []
        for b_idx, pt in enumerate(chunk):
            reharm = _reharm_chord_heuristic(pt.chord)
            note = "Voicing terbuka (add9/m7)" if reharm != pt.chord and b_idx % 2 == 0 else ""
            bars.append(
                {
                    "start_sec": round(pt.start_sec, 2),
                    "end_sec": round(pt.end_sec, 2),
                    "chord": pt.chord,
                    "reharm_chord": reharm,
                    "note": note,
                }
            )

        sections.append(
            {
                "name": name,
                "start_sec": bars[0]["start_sec"],
                "end_sec": bars[-1]["end_sec"],
                "bars": bars,
            }
        )

    return sections


def _build_free_local_arrangement(payload: AIHarmonicInput) -> dict[str, Any]:
    """100% Free local harmonic cleaner, pattern sectioner, and keyboard/band arranger."""
    cleaned_timeline = _clean_short_glitch_chords(payload.chord_timeline)
    sections = _segment_sections_by_pattern(cleaned_timeline)

    tonic = payload.detected_key.split()[0] if payload.detected_key else "C"
    is_minor = "minor" in payload.detected_key.lower()

    sharp_scale = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
    flat_scale = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"]
    use_flat = "b" in tonic or tonic == "F"
    scale = flat_scale if use_flat else sharp_scale
    tonic_idx = scale.index(tonic) if tonic in scale else 0

    def deg(semitones: int) -> str:
        return scale[(tonic_idx + semitones) % 12]

    key_plus_1 = f"{scale[(tonic_idx + 1) % 12]} {'minor' if is_minor else 'major'}"
    key_plus_2 = f"{scale[(tonic_idx + 2) % 12]} {'minor' if is_minor else 'major'}"
    ii = f"{deg(2)}m7"
    iv = f"{deg(5)}"
    v = f"{deg(7)}"
    vi = f"{deg(9)}m7"
    v_over_vii = f"{v}/{deg(11)}"
    iv_over_v = f"{iv}/{v}"
    v_plus_2 = f"{deg(9)}7sus4"
    iv_plus_2 = f"{deg(7)}/{deg(9)}"

    return {
        "ai_mode": "free_local",
        "ai_notice": None,
        "cleaned_key": payload.detected_key,
        "harmony_notes": (
            f"Mode 100% Gratis: progresi dibersihkan & disegmentasi secara lokal dalam {payload.detected_key} "
            f"({payload.bpm:.0f} BPM, {payload.time_signature}). "
            "Ingin aransemen lebih dalam? Klik 'Aransemen via Antigravity / Claude (Gratis)' untuk salin prompt tanpa lirik."
        ),
        "sections": sections,
        "arrangement_suggestions": {
            "passing_chords": [
                {
                    "location": "Transisi I -> vi",
                    "original_transition": f"{tonic} -> {vi}",
                    "suggested_passing": f"{tonic} -> {v_over_vii} -> {vi}",
                    "explanation": "Bass turun melangkah (stepwise descending bass) membuat perpindahan ke chord vi terasa halus di keyboard.",
                },
                {
                    "location": "Menuju IV (Pre-Chorus / Chorus)",
                    "original_transition": f"{tonic} -> {iv}",
                    "suggested_passing": f"{tonic} -> {tonic}7/{deg(4)} -> {iv}maj7",
                    "explanation": "Sisipan secondary dominant dengan bass nada ke-3 mendorong resolusi hangat ke IVmaj7.",
                },
            ],
            "voicing_substitutions": [
                {
                    "original": tonic,
                    "suggested": f"{tonic}add9",
                    "keyboard_voicing": f"LH: {tonic}-{deg(7)} | RH: {deg(2)}-{deg(4)}-{deg(7)}",
                    "context": "Gunakan di Verse/Intro untuk tekstur piano/pad yang lebar tanpa menutupi vokal.",
                },
                {
                    "original": iv,
                    "suggested": f"{iv}maj7",
                    "keyboard_voicing": f"LH: {iv}-{deg(0)} | RH: {deg(4)}-{deg(7)}-{deg(9)}",
                    "context": "Tambahkan nada maj7 untuk nuansa ballad/worship yang hangat.",
                },
                {
                    "original": v,
                    "suggested": iv_over_v,
                    "keyboard_voicing": f"LH: {v} | RH: triad {iv} ({iv}-{deg(9)}-{deg(0)})",
                    "context": "Slash chord IV/V (11th suspended feel) memberi tensi modern sebelum kembali ke I.",
                },
            ],
            "modulation_options": [
                {
                    "target_key": key_plus_2,
                    "semitone_shift": 2,
                    "pivot_progression": f"{iv_plus_2} -> {v_plus_2} -> {deg(2)}",
                    "placement_tip": "Overtone +2 semitone (1 nada penuh) ideal masuk di Chorus terakhir setelah Bridge.",
                },
                {
                    "target_key": key_plus_1,
                    "semitone_shift": 1,
                    "pivot_progression": f"{deg(6)}/{deg(8)} -> {deg(8)}7sus4 -> {deg(1)}",
                    "placement_tip": "Overtone +1 semitone memberi energi klimaks cepat tanpa melompat terlalu tinggi untuk vokalis.",
                },
            ],
            "medley_transitions": [
                {
                    "target_feel": "Medley ke lagu bertempo sama (key sama / relatif)",
                    "bridge_progression": f"{ii} -> {tonic}/{deg(4)} -> {iv} -> {iv_over_v}",
                    "target_key_suggestion": f"{payload.detected_key} atau {deg(7)} major",
                    "tip": "Tahan bass di nada V selama 2 bar dengan cymbal swell untuk jembatan mulus ke lagu berikutnya.",
                },
                {
                    "target_feel": "Medley naik energi (+2 semitone)",
                    "bridge_progression": f"{vi} -> {v_over_vii} -> {iv_plus_2} -> {v_plus_2}",
                    "target_key_suggestion": key_plus_2,
                    "tip": "Gunakan 2 bar instrumental turnaround agar band mengunci tempo lagu kedua sebelum vokal masuk.",
                },
            ],
        },
    }


def arrange_with_ai(payload: AIHarmonicInput) -> dict[str, Any]:
    """Produce a 100% free local arrangement + Zero-Lyrics prompt for Antigravity/Claude Chat.

    Optionally calls Claude API only if the user explicitly configures `ANTHROPIC_API_KEY`.
    """
    validated = AIHarmonicInput.model_validate(payload)
    free_prompt = build_free_chat_prompt(validated)

    api_key = (os.getenv("ANTHROPIC_API_KEY") or "").strip()
    model = (os.getenv("ANTHROPIC_MODEL") or "claude-sonnet-4-20250514").strip()

    if not api_key or api_key.startswith("your_") or api_key == "sk-ant-...":
        logger.info("[OK] Mode 100%% Gratis aktif (Local Arranger + Antigravity/Claude Chat Bridge).")
        result = _build_free_local_arrangement(validated)
        result["free_chat_prompt"] = free_prompt
        return result

    try:
        import anthropic

        client = anthropic.Anthropic(api_key=api_key, timeout=60.0)
        strict_json_str = validated.model_dump_json()
        logger.info(
            "[OK] Mengirim payload harmonik murni (%d events, zero lyrics) ke Claude API (%s)",
            len(validated.chord_timeline),
            model,
        )
        response = client.messages.create(
            model=model,
            max_tokens=4096,
            temperature=0.3,
            system=CHAT_BRIDGE_INSTRUCTIONS,
            messages=[
                {
                    "role": "user",
                    "content": f"DATA HARMONIK MURNI (ZERO LYRICS):\n{strict_json_str}",
                }
            ],
        )
        raw_chunks = [
            block.text for block in response.content if getattr(block, "type", "") == "text"
        ]
        parsed = parse_and_validate_arrangement_json("\n".join(raw_chunks), validated.detected_key)
        parsed["ai_mode"] = "claude_api"
        parsed["ai_model"] = model
        parsed["free_chat_prompt"] = free_prompt
        return parsed
    except Exception as exc:
        logger.warning("[WARN] Claude API gagal (%s). Kembali ke mode gratis lokal.", type(exc).__name__)
        result = _build_free_local_arrangement(validated)
        result["free_chat_prompt"] = free_prompt
        return result
