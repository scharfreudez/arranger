"""YouTube audio fetcher using yt-dlp with optional per-video_id cache and ffmpeg verification."""

from __future__ import annotations

import json
import logging
import re
import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Optional
from urllib.parse import parse_qs, urlparse

logger = logging.getLogger("yt_chord_arranger.audio_fetcher")

BASE_DIR = Path(__file__).resolve().parent
CACHE_DIR = BASE_DIR / "cache"
TMP_DIR = BASE_DIR / "tmp"

YOUTUBE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")


@dataclass
class AudioFetchResult:
    video_id: str
    title: str
    duration: float
    channel: str
    thumbnail: str
    audio_path: Path
    cached: bool
    description: str = ""
    ffmpeg_warning: Optional[str] = None


def extract_video_id(url: str) -> str:
    """Extract and validate an 11-character YouTube video ID from common URL formats."""
    if not url or not isinstance(url, str):
        raise ValueError("URL YouTube tidak boleh kosong.")

    cleaned = url.strip()
    if YOUTUBE_ID_RE.match(cleaned):
        return cleaned

    parsed = urlparse(cleaned)
    host = (parsed.netloc or "").lower().removeprefix("www.")
    if host not in {
        "youtube.com",
        "m.youtube.com",
        "music.youtube.com",
        "youtu.be",
        "youtube-nocookie.com",
    }:
        raise ValueError("URL harus berasal dari YouTube (youtube.com atau youtu.be).")

    video_id = ""
    if host == "youtu.be":
        video_id = parsed.path.lstrip("/").split("/")[0]
    else:
        qs = parse_qs(parsed.query)
        if "v" in qs and qs["v"]:
            video_id = qs["v"][0]
        else:
            parts = [p for p in parsed.path.split("/") if p]
            if len(parts) >= 2 and parts[0] in {"embed", "shorts", "live", "v"}:
                video_id = parts[1]

    if not YOUTUBE_ID_RE.match(video_id):
        raise ValueError("Video ID YouTube tidak valid. Pastikan URL mengarah ke satu video.")

    return video_id


def resolve_ffmpeg() -> tuple[Optional[str], bool, Optional[str]]:
    """Locate ffmpeg on PATH first, then fall back to imageio-ffmpeg if available.

    Returns:
        (ffmpeg_exe_path, in_system_path, warning_message)
    """
    system_ffmpeg = shutil.which("ffmpeg")
    if system_ffmpeg:
        return system_ffmpeg, True, None

    try:
        import imageio_ffmpeg

        bundled = imageio_ffmpeg.get_ffmpeg_exe()
        if bundled and Path(bundled).exists():
            warning = (
                "ffmpeg belum ditemukan di System PATH. Aplikasi menggunakan fallback internal "
                "(imageio-ffmpeg). Disarankan tetap menginstal ffmpeg ke PATH Windows "
                "(mis. `winget install Gyan.FFmpeg`) agar yt-dlp bekerja optimal."
            )
            return bundled, False, warning
    except Exception:
        pass

    warning = (
        "PERINGATAN: ffmpeg belum ditemukan di PATH dan fallback imageio-ffmpeg tidak tersedia. "
        "Instal ffmpeg (`winget install Gyan.FFmpeg`) lalu restart terminal."
    )
    return None, False, warning


def check_environment() -> dict:
    """Inspect yt-dlp, ffmpeg, and librosa availability for health reporting."""
    ffmpeg_exe, in_path, ffmpeg_warning = resolve_ffmpeg()

    yt_dlp_ok = False
    yt_dlp_version = None
    try:
        import yt_dlp

        yt_dlp_ok = True
        yt_dlp_version = getattr(yt_dlp.version, "__version__", "installed")
    except Exception:
        pass

    librosa_ok = False
    librosa_version = None
    try:
        import librosa

        librosa_ok = True
        librosa_version = getattr(librosa, "__version__", "installed")
    except Exception:
        pass

    return {
        "yt_dlp_installed": yt_dlp_ok,
        "yt_dlp_version": yt_dlp_version,
        "ffmpeg_in_path": in_path,
        "ffmpeg_available": ffmpeg_exe is not None,
        "ffmpeg_warning": ffmpeg_warning,
        "librosa_installed": librosa_ok,
        "librosa_version": librosa_version,
    }


def _convert_to_wav(input_path: Path, output_wav: Path, ffmpeg_exe: str) -> None:
    """Convert any downloaded media file into 22050Hz mono PCM WAV for reliable librosa loading."""
    cmd = [
        ffmpeg_exe,
        "-y",
        "-i",
        str(input_path),
        "-vn",
        "-ac",
        "1",
        "-ar",
        "22050",
        "-acodec",
        "pcm_s16le",
        str(output_wav),
    ]
    proc = subprocess.run(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        check=False,
    )
    if proc.returncode != 0 or not output_wav.exists():
        err_tail = (proc.stderr or "").strip().splitlines()[-3:]
        raise RuntimeError(f"Konversi audio ke WAV gagal via ffmpeg: {' | '.join(err_tail)}")


def fetch_youtube_audio(
    url: str,
    use_cache: bool = True,
    progress_cb: Optional[Callable[[str, int], None]] = None,
) -> AudioFetchResult:
    """Download YouTube audio as a clean mono 22050Hz WAV and return metadata."""
    import yt_dlp

    video_id = extract_video_id(url)
    ffmpeg_exe, _in_path, ffmpeg_warning = resolve_ffmpeg()
    if ffmpeg_warning:
        logger.warning(ffmpeg_warning)

    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    TMP_DIR.mkdir(parents=True, exist_ok=True)

    cached_wav = CACHE_DIR / f"{video_id}.wav"
    cached_meta = CACHE_DIR / f"{video_id}.meta.json"

    if use_cache and cached_wav.exists() and cached_meta.exists():
        try:
            meta = json.loads(cached_meta.read_text(encoding="utf-8"))
            if progress_cb:
                progress_cb("Menggunakan audio cache lokal", 30)
            logger.info("[OK] Memuat audio dari cache lokal untuk video_id=%s", video_id)
            return AudioFetchResult(
                video_id=video_id,
                title=meta.get("title", video_id),
                duration=float(meta.get("duration", 0.0)),
                channel=meta.get("channel", ""),
                thumbnail=meta.get("thumbnail", f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"),
                audio_path=cached_wav,
                cached=True,
                description=str(meta.get("description") or ""),
                ffmpeg_warning=ffmpeg_warning,
            )
        except Exception:
            pass

    if not ffmpeg_exe:
        raise RuntimeError(
            "ffmpeg tidak ditemukan di PATH. Instal ffmpeg terlebih dahulu (`winget install Gyan.FFmpeg`)."
        )

    if progress_cb:
        progress_cb("Mengambil metadata & mengunduh audio YouTube", 10)

    work_dir = Path(tempfile.mkdtemp(prefix=f"yt_{video_id}_", dir=str(TMP_DIR)))
    out_template = str(work_dir / f"{video_id}.%(ext)s")

    ydl_opts = {
        "format": "bestaudio/best",
        "outtmpl": out_template,
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "socket_timeout": 30,
        "retries": 2,
    }

    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(f"https://www.youtube.com/watch?v={video_id}", download=True)
            downloaded_path = Path(ydl.prepare_filename(info))
            if not downloaded_path.exists():
                candidates = list(work_dir.glob(f"{video_id}.*"))
                if not candidates:
                    raise RuntimeError("yt-dlp selesai tetapi file audio tidak ditemukan.")
                downloaded_path = candidates[0]

        title = str(info.get("title") or video_id)
        duration = float(info.get("duration") or 0.0)
        channel = str(info.get("uploader") or info.get("channel") or "")
        thumbnail = str(
            info.get("thumbnail") or f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"
        )
        description = str(info.get("description") or "")

        if duration > 15 * 60:
            raise ValueError(
                "Durasi video melebihi batas 15 menit untuk analisis chord lokal real-time."
            )

        if progress_cb:
            progress_cb("Mengonversi audio ke WAV 22kHz mono", 25)

        target_wav = cached_wav if use_cache else (TMP_DIR / f"{video_id}_temp.wav")
        _convert_to_wav(downloaded_path, target_wav, ffmpeg_exe)

        if use_cache:
            meta_payload = {
                "video_id": video_id,
                "title": title,
                "duration": duration,
                "channel": channel,
                "thumbnail": thumbnail,
                "description": description,
            }
            cached_meta.write_text(json.dumps(meta_payload, ensure_ascii=False, indent=2), encoding="utf-8")

        logger.info("[OK] Audio siap dianalisis: video_id=%s duration=%.1fs", video_id, duration)
        return AudioFetchResult(
            video_id=video_id,
            title=title,
            duration=duration,
            channel=channel,
            thumbnail=thumbnail,
            audio_path=target_wav,
            cached=False,
            description=description,
            ffmpeg_warning=ffmpeg_warning,
        )
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


def cleanup_audio(audio_path: Path, keep_cache: bool) -> None:
    """Remove temporary WAV file when caching is disabled."""
    if keep_cache:
        return
    try:
        if audio_path.exists() and audio_path.parent == TMP_DIR:
            audio_path.unlink(missing_ok=True)
            logger.info("[OK] File audio sementara dibersihkan: %s", audio_path.name)
    except Exception as exc:
        logger.warning("Gagal membersihkan file sementara %s: %s", audio_path.name, type(exc).__name__)


def clear_audio_cache() -> int:
    """Delete all cached audio files and return count removed."""
    if not CACHE_DIR.exists():
        return 0
    count = 0
    for item in CACHE_DIR.iterdir():
        if item.is_file():
            item.unlink(missing_ok=True)
            count += 1
    return count
