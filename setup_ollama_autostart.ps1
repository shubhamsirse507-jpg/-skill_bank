# ============================================================
# Skill-Verse — Ollama Auto-Start Setup Script
# Run this ONCE as Administrator in PowerShell:
#   Right-click PowerShell → "Run as Administrator"
#   Then run: .\setup_ollama_autostart.ps1
# ============================================================

$ollamaExe = "C:\Users\shubh\AppData\Local\Programs\Ollama\ollama.exe"

# 1. Register Windows Task Scheduler job — starts Ollama at every login
$action   = New-ScheduledTaskAction -Execute $ollamaExe -Argument "serve"
$trigger  = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit 0 -RestartCount 3 `
            -RestartInterval (New-TimeSpan -Minutes 1)
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME `
             -LogonType Interactive -RunLevel Limited

Register-ScheduledTask `
    -TaskName   "OllamaAutoStart" `
    -Action     $action `
    -Trigger    $trigger `
    -Settings   $settings `
    -Principal  $principal `
    -Description "Auto-start Ollama AI server on login for Skill-Verse" `
    -Force

Write-Host "✅ Task registered. Ollama will now auto-start on every login." -ForegroundColor Green
Write-Host "   To verify: Get-ScheduledTask -TaskName OllamaAutoStart"
