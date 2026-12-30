"""FastAPI backend for yt-chord-arranger.

Binds strictly to 127.0.0.1 (loopback-only).
Enforces Zero-Lyrics AI isolation: only structured harmonic data is ever sent to Claude.
"""

from __future__ import annotations

import logging
import os
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Optional

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from backend.analyzer import get_active_detector
from backend.arranger import (
    AIHarmonicInput,
    arrange_with_ai,
    build_free_chat_prompt,
    parse_and_validate_arrangement_json,
)
from backend.audio_fetcher import (
    check_environment,
    cleanup_audio,
    clear_audio_cache,
    extract_video_id,
    fetch_youtube_audio,
)

PROJECT_ROOT = Path(__file__).resolve().parent.parent
FRONTEND_DIR = PROJECT_ROOT / "frontend"

load_dotenv(PROJECT_ROOT / ".env")

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("yt_chord_arranger.api")

app = FastAPI(
    title="yt-chord-arranger API",
    version="1.0.0",
    description="Local YouTube audio-to-chord extractor & AI harmony arranger (Zero-Lyrics architecture).",
)

# Restrict CORS strictly to local loopback origins
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://127.0.0.1:5173",
        "http://localhost:5173",
        "http://127.0.0.1:8000",
        "http://localhost:8000",
    ],
    allow_credentials=False,
    allow_methods=["GET", "POST", "DELETE"],
    allow_headers=["Content-Type"],
)


class AnalyzeRequest(BaseModel):
    url: str = Field(..., min_length=5, max_length=500)
    use_cache: bool = True


class ImportArrangementRequest(BaseModel):
    raw_json: str = Field(..., min_length=2, max_length=200000)
    fallback_key: str = "C major"


class JobState:
    def __init__(self, job_id: str, url: str) -> None:
        self.job_id = job_id
        self.url = url
        self.status = "queued"  # queued | downloading | analyzing | arranging | completed | error
        self.stage_index = 0  # 0=queued, 1=downloading, 2=analyzing, 3=arranging, 4=completed
        self.progress = 0
        self.message = "Menyiapkan analisis..."
        self.result: Optional[dict[str, Any]] = None
        self.error: Optional[str] = None
        self.created_at = time.time()

    def to_dict(self) -> dict[str, Any]:
        return {
            "job_id": self.job_id,
            "status": self.status,
            "stage_index": self.stage_index,
            "progress": self.progress,
            "message": self.message,
            "result": self.result,
            "error": self.error,
        }


JOBS: dict[str, JobState] = {}
JOBS_LOCK = threading.Lock()


def _update_job(
    job_id: str,
    *,
    status: Optional[str] = None,
    stage_index: Optional[int] = None,
    progress: Optional[int] = None,
    message: Optional[str] = None,
    result: Optional[dict[str, Any]] = None,
    error: Optional[str] = None,
) -> None:
    with JOBS_LOCK:
        job = JOBS.get(job_id)
        if not job:
            return
        if status is not None:
            job.status = status
        if stage_index is not None:
            job.stage_index = stage_index
        if progress is not None:
            job.progress = progress
        if message is not None:
            job.message = message
        if result is not None:
            job.result = result
        if error is not None:
            job.error = error


def _run_analysis_pipeline(job_id: str, url: str, use_cache: bool) -> None:
    audio_result = None
    try:
        # Stage 1: Downloading Audio
        _update_job(
            job_id,
            status="downloading",
            stage_index=1,
            progress=8,
            message="Mengunduh audio dari YouTube via yt-dlp...",
        )
        audio_result = fetch_youtube_audio(
            url,
            use_cache=use_cache,
            progress_cb=lambda msg, pct: _update_job(
                job_id, status="downloading", stage_index=1, progress=pct, message=msg
            ),
        )

        # Stage 2: Analyzing Chords
        _update_job(
            job_id,
            status="analyzing",
            stage_index=2,
            progress=35,
            message="Mendeteksi BPM, tangga nada, dan progresi chord...",
        )
        detector = get_active_detector()
        analysis = detector.analyze(
            audio_result.audio_path,
            progress_cb=lambda msg, pct: _update_job(
                job_id, status="analyzing", stage_index=2, progress=pct, message=msg
            ),
        )

        # Stage 3: AI Arranging (STRICT ZERO-LYRICS PAYLOAD ONLY)
        _update_job(
            job_id,
            status="arranging",
            stage_index=3,
            progress=84,
            message="Membersihkan progresi & menyusun saran aransemen AI (tanpa lirik)...",
        )
        ai_payload = AIHarmonicInput.model_validate(analysis.to_ai_payload())
        arrangement = arrange_with_ai(ai_payload)

        combined_result = {
            "video": {
                "video_id": audio_result.video_id,
                "title": audio_result.title,
                "duration": audio_result.duration,
                "channel": audio_result.channel,
                "thumbnail": audio_result.thumbnail,
                "cached_audio": audio_result.cached,
                # Local-only raw YouTube description for client-side lyrics extraction (NEVER sent to AI)
                "local_description": audio_result.description,
            },
            "analysis": {
                "bpm": round(analysis.bpm, 1),
                "detected_key": analysis.detected_key,
                "time_signature": analysis.time_signature,
                "duration_sec": analysis.duration_sec,
                "detector_backend": analysis.detector_backend,
                "raw_chord_count": len(analysis.chord_timeline),
                "chord_timeline": [
                    {
                        "start_sec": ev.start_sec,
                        "end_sec": ev.end_sec,
                        "chord": ev.chord,
                        "bar": ev.bar,
                        "beat": ev.beat,
                        "confidence": ev.confidence,
                    }
                    for ev in analysis.chord_timeline
                ],
            },
            "arrangement": arrangement,
            "warnings": [w for w in [audio_result.ffmpeg_warning] if w],
            "privacy_audit": {
                "lyrics_sent_to_ai": False,
                "ai_payload_fields": ["bpm", "detected_key", "time_signature", "chord_timeline"],
            },
        }

        _update_job(
            job_id,
            status="completed",
            stage_index=4,
            progress=100,
            message="Analisis selesai.",
            result=combined_result,
        )
    except Exception as exc:
        logger.error("[ERROR] Pipeline gagal (%s): %s", type(exc).__name__, str(exc))
        _update_job(
            job_id,
            status="error",
            progress=0,
            message=f"Gagal memproses audio ({type(exc).__name__})",
            error=str(exc),
        )
    finally:
        if audio_result is not None:
            cleanup_audio(audio_result.audio_path, keep_cache=use_cache)


@app.get("/api/health")
def health_check() -> dict[str, Any]:
    env = check_environment()
    api_key = (os.getenv("ANTHROPIC_API_KEY") or "").strip()
    has_claude_key = bool(api_key and not api_key.startswith("your_") and api_key != "sk-ant-...")
    try:
        detector_name = get_active_detector().name
    except Exception:
        detector_name = "unavailable"

    return {
        "status": "ok",
        "detector_backend": detector_name,
        "mode": "free_antigravity_claude_bridge" if not has_claude_key else "claude_api",
        "claude_api_configured": has_claude_key,
        "environment": env,
    }


@app.post("/api/import-arrangement")
def import_chat_arrangement(req: ImportArrangementRequest) -> dict[str, Any]:
    """Validate and normalize JSON pasted from Antigravity or Claude Chat (100% Free)."""
    try:
        arrangement = parse_and_validate_arrangement_json(req.raw_json, req.fallback_key)
        return {"arrangement": arrangement}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/analyze")
def start_analysis(req: AnalyzeRequest) -> dict[str, Any]:
    try:
        video_id = extract_video_id(req.url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    job_id = uuid.uuid4().hex[:12]
    job = JobState(job_id=job_id, url=req.url)
    with JOBS_LOCK:
        # Prune old jobs (> 2 hours)
        now = time.time()
        stale = [jid for jid, j in JOBS.items() if now - j.created_at > 7200]
        for jid in stale:
            JOBS.pop(jid, None)
        JOBS[job_id] = job

    worker = threading.Thread(
        target=_run_analysis_pipeline,
        args=(job_id, req.url, req.use_cache),
        daemon=True,
    )
    worker.start()
    return {"job_id": job_id, "video_id": video_id, "status": "queued"}


@app.get("/api/jobs/{job_id}")
def get_job_status(job_id: str) -> dict[str, Any]:
    with JOBS_LOCK:
        job = JOBS.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Job ID tidak ditemukan.")
        return job.to_dict()


@app.delete("/api/cache")
def delete_cache() -> dict[str, Any]:
    removed = clear_audio_cache()
    return {"cleared_files": removed}


@app.get("/api/sample-session")
def get_sample_session() -> dict[str, Any]:
    """Provide a realistic sample harmonic session so users can test transpose, seek, reharm & ChordPro immediately."""
    sample_timeline = [
        {"start_sec": 0.0, "end_sec": 3.2, "chord": "G", "bar": 1, "beat": 1, "confidence": 0.91},
        {"start_sec": 3.2, "end_sec": 6.4, "chord": "D/F#", "bar": 2, "beat": 1, "confidence": 0.87},
        {"start_sec": 6.4, "end_sec": 9.6, "chord": "Em7", "bar": 3, "beat": 1, "confidence": 0.92},
        {"start_sec": 9.6, "end_sec": 12.8, "chord": "C", "bar": 4, "beat": 1, "confidence": 0.90},
        {"start_sec": 12.8, "end_sec": 16.0, "chord": "G", "bar": 5, "beat": 1, "confidence": 0.93},
        {"start_sec": 16.0, "end_sec": 19.2, "chord": "D/F#", "bar": 6, "beat": 1, "confidence": 0.88},
        {"start_sec": 19.2, "end_sec": 22.4, "chord": "Em7", "bar": 7, "beat": 1, "confidence": 0.90},
        {"start_sec": 22.4, "end_sec": 25.6, "chord": "C", "bar": 8, "beat": 1, "confidence": 0.89},
        {"start_sec": 25.6, "end_sec": 28.8, "chord": "Am7", "bar": 9, "beat": 1, "confidence": 0.88},
        {"start_sec": 28.8, "end_sec": 32.0, "chord": "G/B", "bar": 10, "beat": 1, "confidence": 0.86},
        {"start_sec": 32.0, "end_sec": 35.2, "chord": "C", "bar": 11, "beat": 1, "confidence": 0.91},
        {"start_sec": 35.2, "end_sec": 38.4, "chord": "Dsus4", "bar": 12, "beat": 1, "confidence": 0.85},
        {"start_sec": 38.4, "end_sec": 41.6, "chord": "G", "bar": 13, "beat": 1, "confidence": 0.94},
        {"start_sec": 41.6, "end_sec": 44.8, "chord": "C", "bar": 14, "beat": 1, "confidence": 0.91},
        {"start_sec": 44.8, "end_sec": 48.0, "chord": "Em7", "bar": 15, "beat": 1, "confidence": 0.92},
        {"start_sec": 48.0, "end_sec": 51.2, "chord": "D", "bar": 16, "beat": 1, "confidence": 0.90},
        {"start_sec": 51.2, "end_sec": 54.4, "chord": "F#m7b5", "bar": 17, "beat": 1, "confidence": 0.83},
        {"start_sec": 54.4, "end_sec": 57.6, "chord": "B7", "bar": 18, "beat": 1, "confidence": 0.85},
        {"start_sec": 57.6, "end_sec": 60.8, "chord": "Em7", "bar": 19, "beat": 1, "confidence": 0.91},
        {"start_sec": 60.8, "end_sec": 64.0, "chord": "C/D", "bar": 20, "beat": 1, "confidence": 0.87},
    ]
    sample_ai_input = AIHarmonicInput(
        bpm=75.0,
        detected_key="G major",
        time_signature="4/4",
        chord_timeline=[
            {
                "start_sec": item["start_sec"],
                "end_sec": item["end_sec"],
                "chord": item["chord"],
            }
            for item in sample_timeline
        ],
    )
    return {
        "video": {
            "video_id": "",
            "title": "Contoh Sesi Latihan — Progresi Pop/Ballad (G Major, 75 BPM)",
            "duration": 64.0,
            "channel": "Demo Workspace",
            "thumbnail": "",
            "cached_audio": False,
        },
        "analysis": {
            "bpm": 75.0,
            "detected_key": "G major",
            "time_signature": "4/4",
            "duration_sec": 64.0,
            "detector_backend": "librosa-hpss-chroma",
            "raw_chord_count": len(sample_timeline),
            "chord_timeline": sample_timeline,
        },
        "arrangement": {
            "ai_mode": "sample",
            "ai_notice": None,
            "free_chat_prompt": build_free_chat_prompt(sample_ai_input),
            "cleaned_key": "G major",
            "harmony_notes": "Progresi I - V/7 - vi7 - IV stabil di G major dengan gerakan bass turun (G - F# - E) dan jembatan minor ii-V (F#m7b5 - B7) menuju Em7.",
            "sections": [
                {
                    "name": "Intro",
                    "start_sec": 0.0,
                    "end_sec": 12.8,
                    "bars": [
                        {"start_sec": 0.0, "end_sec": 3.2, "chord": "G", "reharm_chord": "Gadd9", "note": "Pad hangat + arpeggio"},
                        {"start_sec": 3.2, "end_sec": 6.4, "chord": "D/F#", "reharm_chord": "Dadd9/F#", "note": "Bass F# melangkah turun"},
                        {"start_sec": 6.4, "end_sec": 9.6, "chord": "Em7", "reharm_chord": "Em9", "note": ""},
                        {"start_sec": 9.6, "end_sec": 12.8, "chord": "C", "reharm_chord": "Cmaj9", "note": ""},
                    ],
                },
                {
                    "name": "Verse 1",
                    "start_sec": 12.8,
                    "end_sec": 25.6,
                    "bars": [
                        {"start_sec": 12.8, "end_sec": 16.0, "chord": "G", "reharm_chord": "Gadd9", "note": "Electric piano lembut"},
                        {"start_sec": 16.0, "end_sec": 19.2, "chord": "D/F#", "reharm_chord": "D/F#", "note": ""},
                        {"start_sec": 19.2, "end_sec": 22.4, "chord": "Em7", "reharm_chord": "Em7", "note": ""},
                        {"start_sec": 22.4, "end_sec": 25.6, "chord": "C", "reharm_chord": "Cmaj7", "note": ""},
                    ],
                },
                {
                    "name": "Pre-Chorus",
                    "start_sec": 25.6,
                    "end_sec": 38.4,
                    "bars": [
                        {"start_sec": 25.6, "end_sec": 28.8, "chord": "Am7", "reharm_chord": "Am9", "note": "Mulai naik dinamika"},
                        {"start_sec": 28.8, "end_sec": 32.0, "chord": "G/B", "reharm_chord": "Gadd9/B", "note": "Bass naik A -> B -> C"},
                        {"start_sec": 32.0, "end_sec": 35.2, "chord": "C", "reharm_chord": "Cmaj7", "note": ""},
                        {"start_sec": 35.2, "end_sec": 38.4, "chord": "Dsus4", "reharm_chord": "C/D", "note": "Tahan 1 bar sebelum Chorus"},
                    ],
                },
                {
                    "name": "Chorus",
                    "start_sec": 38.4,
                    "end_sec": 51.2,
                    "bars": [
                        {"start_sec": 38.4, "end_sec": 41.6, "chord": "G", "reharm_chord": "Gadd9", "note": "Full band masuk"},
                        {"start_sec": 41.6, "end_sec": 44.8, "chord": "C", "reharm_chord": "Cmaj7", "note": ""},
                        {"start_sec": 44.8, "end_sec": 48.0, "chord": "Em7", "reharm_chord": "Em9", "note": ""},
                        {"start_sec": 48.0, "end_sec": 51.2, "chord": "D", "reharm_chord": "Dsus4", "note": ""},
                    ],
                },
                {
                    "name": "Bridge",
                    "start_sec": 51.2,
                    "end_sec": 64.0,
                    "bars": [
                        {"start_sec": 51.2, "end_sec": 54.4, "chord": "F#m7b5", "reharm_chord": "F#m7b5", "note": "Secondary ii-V menuju vi"},
                        {"start_sec": 54.4, "end_sec": 57.6, "chord": "B7", "reharm_chord": "B7b9", "note": "Tensi dominan kuat"},
                        {"start_sec": 57.6, "end_sec": 60.8, "chord": "Em7", "reharm_chord": "Em9", "note": ""},
                        {"start_sec": 60.8, "end_sec": 64.0, "chord": "C/D", "reharm_chord": "D11", "note": "Siap modulasi / balik Chorus"},
                    ],
                },
            ],
            "arrangement_suggestions": {
                "passing_chords": [
                    {
                        "location": "Chorus bar 1 -> bar 2 (G -> C)",
                        "original_transition": "G -> C",
                        "suggested_passing": "G -> G7/B -> Cmaj7",
                        "explanation": "Tambahkan G7/B pada ketukan ke-4 bar pertama untuk tarikan bass B menuju C.",
                    },
                    {
                        "location": "Pre-Chorus bar 3 -> bar 4 (C -> Dsus4)",
                        "original_transition": "C -> Dsus4",
                        "suggested_passing": "C -> C#dim7 -> Dsus4",
                        "explanation": "C#dim7 sebagai chromatic passing chord memberi efek lift gospel/pop menjelang Chorus.",
                    },
                ],
                "voicing_substitutions": [
                    {
                        "original": "G",
                        "suggested": "Gadd9",
                        "keyboard_voicing": "LH: G-D | RH: A-B-D-G",
                        "context": "Memberi ruang akustik bersih saat piano mengiringi vokal utama.",
                    },
                    {
                        "original": "C",
                        "suggested": "Cmaj9",
                        "keyboard_voicing": "LH: C-G | RH: B-D-E-G",
                        "context": "Lebih modern dan lembut dibanding triad C polos di posisi akar.",
                    },
                    {
                        "original": "Dsus4",
                        "suggested": "C/D",
                        "keyboard_voicing": "LH: D-A | RH: C-E-G",
                        "context": "Slash chord IV/V menciptakan nuansa D11 yang menggantung halus menuju G.",
                    },
                ],
                "modulation_options": [
                    {
                        "target_key": "A major",
                        "semitone_shift": 2,
                        "pivot_progression": "C/D -> D/E -> E7sus4 -> Aadd9",
                        "placement_tip": "Paling efektif setelah Bridge bar terakhir sebelum masuk Chorus klimaks.",
                    },
                    {
                        "target_key": "Ab major",
                        "semitone_shift": 1,
                        "pivot_progression": "C/D -> Db/Eb -> Eb7sus4 -> Abadd9",
                        "placement_tip": "Overtone setengah nada (+1) terasa dramatis namun tetap nyaman di rentang vokal tinggi.",
                    },
                ],
                "medley_transitions": [
                    {
                        "target_feel": "Medley ke lagu ballad di D major (V)",
                        "bridge_progression": "Em7 -> Cmaj7 -> G/B -> A7sus4 -> D",
                        "target_key_suggestion": "D major",
                        "tip": "Gunakan G/B lalu A7sus4 sebagai pivot ii-V di kunci tujuan D major.",
                    },
                    {
                        "target_feel": "Medley ke lagu upbeat di G major",
                        "bridge_progression": "C -> D/F# -> Em7 -> C/D (drum build 2 bar)",
                        "target_key_suggestion": "G major",
                        "tip": "Kunci bass di nada D pada 2 bar terakhir sambil hi-hat mengantar tempo baru.",
                    },
                ],
            },
        },
        "warnings": [],
        "privacy_audit": {
            "lyrics_sent_to_ai": False,
            "ai_payload_fields": ["bpm", "detected_key", "time_signature", "chord_timeline"],
        },
    }


# Serve static frontend files cleanly at root (after all /api routes) as a convenient single-port option
if FRONTEND_DIR.exists():
    app.mount("/", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="frontend")


if __name__ == "__main__":
    import uvicorn

    host = os.getenv("BACKEND_HOST", "127.0.0.1")
    port = int(os.getenv("BACKEND_PORT", "8000"))
    # Enforce loopback-only binding
    if host not in {"127.0.0.1", "localhost"}:
        logger.warning("Memaksa bind ke 127.0.0.1 demi keamanan loopback.")
        host = "127.0.0.1"
    uvicorn.run("backend.main:app", host=host, port=port, reload=False)
