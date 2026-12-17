# 로컬 AI 끄기 (Ollama 및 선택형 llama-server 포함)
$B = Split-Path -Parent $MyInvocation.MyCommand.Path
Get-Process ollama, llama-server, python, node -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$B*" } | Stop-Process -Force
Get-Process | Where-Object { $_.Path -like "$B\ollama\*" -or $_.Path -like "$B\llama\*" } | Stop-Process -Force -ErrorAction SilentlyContinue
Write-Host '로컬 AI를 껐습니다.'
Start-Sleep -Seconds 2
