# Launcher yt-chord-arranger (Backend FastAPI 127.0.0.1:8000 + Frontend 127.0.0.1:5173)
$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $ProjectRoot

$PythonExe = Join-Path $ProjectRoot ".venv\Scripts\python.exe"
if (-not (Test-Path $PythonExe)) {
    Write-Host "[ERROR] Virtual environment .venv tidak ditemukan. Jalankan setup Python terlebih dahulu:" -ForegroundColor Red
    Write-Host "  py -3.11 -m venv .venv"
    Write-Host "  .\.venv\Scripts\pip.exe install -r requirements.txt"
    exit 1
}

if (-not (Test-Path (Join-Path $ProjectRoot ".env"))) {
    Write-Host "[INFO] Membuat .env dari .env.example (Mode 100% Gratis — tanpa API key berbayar)..." -ForegroundColor Cyan
    Copy-Item (Join-Path $ProjectRoot ".env.example") (Join-Path $ProjectRoot ".env")
}

# Verifikasi ffmpeg di PATH
$ffmpegCmd = Get-Command ffmpeg -ErrorAction SilentlyContinue
if (-not $ffmpegCmd) {
    Write-Host "[WARN] ffmpeg belum ditemukan di System PATH Windows." -ForegroundColor Yellow
    Write-Host "       Aplikasi akan memakai fallback internal imageio-ffmpeg, namun instalasi" -ForegroundColor Yellow
    Write-Host "       ffmpeg ke PATH tetap disarankan: winget install Gyan.FFmpeg" -ForegroundColor Yellow
} else {
    Write-Host "[OK] ffmpeg ditemukan: $($ffmpegCmd.Source)" -ForegroundColor Green
}

Write-Host "[OK] Menjalankan Backend FastAPI di http://127.0.0.1:8000" -ForegroundColor Cyan
Write-Host "[OK] Menjalankan Frontend Server di http://127.0.0.1:5173" -ForegroundColor Cyan
Write-Host "Tekan Ctrl+C untuk menghentikan kedua server." -ForegroundColor Gray

$backendProc = Start-Process -FilePath $PythonExe `
    -ArgumentList "-m", "uvicorn", "backend.main:app", "--host", "127.0.0.1", "--port", "8000" `
    -WorkingDirectory $ProjectRoot `
    -NoNewWindow -PassThru

$frontendProc = Start-Process -FilePath $PythonExe `
    -ArgumentList "-m", "http.server", "5173", "--bind", "127.0.0.1", "--directory", (Join-Path $ProjectRoot "frontend") `
    -WorkingDirectory $ProjectRoot `
    -NoNewWindow -PassThru

try {
    Start-Sleep -Seconds 2
    Write-Host ""
    Write-Host "Buka browser Anda ke: http://127.0.0.1:5173 (atau http://127.0.0.1:8000)" -ForegroundColor Green
    while (-not $backendProc.HasExited -and -not $frontendProc.HasExited) {
        Start-Sleep -Milliseconds 500
    }
} finally {
    Write-Host "`nMenghentikan server yt-chord-arranger..." -ForegroundColor Yellow
    if ($backendProc -and -not $backendProc.HasExited) { Stop-Process -Id $backendProc.Id -Force -ErrorAction SilentlyContinue }
    if ($frontendProc -and -not $frontendProc.HasExited) { Stop-Process -Id $frontendProc.Id -Force -ErrorAction SilentlyContinue }
}
