# ============================================================
# Skill-Verse — Start Ollama + Cloudflare Tunnel
# Run this ONCE after every reboot (or add to Task Scheduler)
# 
# FIRST TIME SETUP:
#   1. Download cloudflared.exe from:
#      https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe
#   2. Save it to: C:\Users\shubh\AppData\Local\Programs\Ollama\cloudflared.exe
#   3. Run this script
# ============================================================

$ollamaExe     = "C:\Users\shubh\AppData\Local\Programs\Ollama\ollama.exe"
$cloudflaredExe = "C:\Users\shubh\AppData\Local\Programs\Ollama\cloudflared.exe"
$logFile        = "$PSScriptRoot\ollama_tunnel.log"

Write-Host "[*] Starting Ollama server..." -ForegroundColor Cyan
Start-Process -FilePath $ollamaExe -ArgumentList "serve" -WindowStyle Minimized
Start-Sleep -Seconds 3

# Check Ollama is up
try {
    $tags = Invoke-RestMethod -Uri "http://127.0.0.1:11434/api/tags" -TimeoutSec 3
    Write-Host "[OK] Ollama is running. Models: $(($tags.models | ForEach-Object { $_.name }) -join ', ')" -ForegroundColor Green
} catch {
    Write-Host "[!] Ollama did not start cleanly. Waiting 5 more seconds..." -ForegroundColor Yellow
    Start-Sleep -Seconds 5
}

# Check cloudflared exists
if (-not (Test-Path $cloudflaredExe)) {
    Write-Host ""
    Write-Host "[ERROR] cloudflared.exe not found at: $cloudflaredExe" -ForegroundColor Red
    Write-Host ""
    Write-Host "[Download] Get it from:" -ForegroundColor Yellow
    Write-Host "   https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe"
    Write-Host "   Save as: $cloudflaredExe"
    Write-Host ""
    Write-Host "   Then re-run this script."
    Read-Host "Press Enter to exit"
    exit 1
}

Write-Host ""
Write-Host "[*] Starting Cloudflare Tunnel on port 11434..." -ForegroundColor Cyan
Write-Host "   The public URL will appear below (looks like https://xxxx.trycloudflare.com)"
Write-Host "   Copy that URL and set it as OLLAMA_HOST in your Render environment variables."
Write-Host ""
Write-Host "-------------------------------------------------" -ForegroundColor DarkGray

# Start tunnel — this keeps running and prints the public URL
& $cloudflaredExe tunnel --url http://127.0.0.1:11434 2>&1 | Tee-Object -FilePath $logFile
