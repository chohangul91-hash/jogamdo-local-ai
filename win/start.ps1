# 조감도(JoGamDo) 켜기(윈도우용) — 이 폴더 안의 프로그램만 쓰며, 모델이 없으면 온라인에서 자동 다운로드한다
$ErrorActionPreference = 'Stop'
$B = Split-Path -Parent $MyInvocation.MyCommand.Path
New-Item -ItemType Directory -Force -Path "$B\logs" | Out-Null

# i5-12400(물리 6코어 / 논리 12스레드) 등 CPU 전용 PC에서는 논리 스레드 전체를 쓰면 캐시·메모리 경합으로 느려진다.
# 물리 코어 수 합계를 기본 스레드 수로 두고, LOCAL_AI_THREADS 환경변수가 있으면 그 값을 우선한다.
$physCores = 6
$logicalCores = 12
try {
    $cpus = @(Get-CimInstance Win32_Processor -ErrorAction Stop)
    $pSum = ($cpus | Measure-Object -Property NumberOfCores -Sum).Sum
    $lSum = ($cpus | Measure-Object -Property NumberOfLogicalProcessors -Sum).Sum
    if ($pSum -ge 1) { $physCores = [int]$pSum }
    if ($lSum -ge 1) { $logicalCores = [int]$lSum } else { $logicalCores = [Environment]::ProcessorCount }
} catch {
    if ([Environment]::ProcessorCount -ge 1) { $logicalCores = [Environment]::ProcessorCount }
}
if (-not $env:LOCAL_AI_THREADS) { $env:LOCAL_AI_THREADS = [string]$physCores }

# 16GB(<=18GB) PC에서 기동 전 여유 RAM 이 7.0GB 미만이면 스왑·멈춤을 막기 위해 24576 으로 안전 조정한다.
# 사용자가 LOCAL_AI_CTX 를 지정한 경우 그 값을 그대로 고정한다.
$ctx = '32768'
if ($env:LOCAL_AI_CTX) {
    $ctx = $env:LOCAL_AI_CTX
} else {
    try {
        $os = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop
        $totalGB = ([double]$os.TotalVisibleMemorySize * 1KB) / 1GB
        $freeGB = ([double]$os.FreePhysicalMemory * 1KB) / 1GB
        if ($totalGB -le 18.0 -and $freeGB -lt 7.0) { $ctx = '24576' }
    } catch { }
}

$env:OLLAMA_MODELS = "$B\models"
$env:OLLAMA_HOST = '127.0.0.1:11434'
$env:OLLAMA_CONTEXT_LENGTH = $ctx      # 기본 32768(한글 약 5만 자), 16GB PC 여유 RAM 7GB 미만 시 24576
$env:OLLAMA_KEEP_ALIVE = '-1'          # 모델을 내려놓지 않는다(내려놓을 때 멈추는 문제 회피)
$env:OLLAMA_FLASH_ATTENTION = '1'
$env:OLLAMA_KV_CACHE_TYPE = 'q8_0'     # KV 캐시 메모리 약 절반 절약(16GB PC 스왑 방지, 품질 저하 거의 없음)
$env:OLLAMA_NUM_PARALLEL = '1'
$env:OLLAMA_MAX_LOADED_MODELS = '1'
$env:OLLAMA_NO_CLOUD = '1'             # 켜질 때 스스로 ollama.com 에 접속하는 것을 끈다(모델 받기는 그대로 된다)
$env:NO_PROXY = '127.0.0.1,localhost'
if (-not $env:LOCAL_AI_ENGINE) { $env:LOCAL_AI_ENGINE = 'ollama' }

function Up($url) {
    try { $r = [System.Net.WebRequest]::Create($url); $r.Proxy = $null; $r.Timeout = 3000; $r.GetResponse().Close(); $true } catch { $false }
}
function EngineUp() {
    if ($env:LOCAL_AI_ENGINE -eq 'llamacpp') {
        return (Up 'http://127.0.0.1:11434/health') -or (Up 'http://127.0.0.1:11434/api/version')
    }
    return (Up 'http://127.0.0.1:11434/api/version')
}
function FindLlamaBlob() {
    $man = "$B\models\manifests\registry.ollama.ai\library\gemma4\12b-it-qat"
    if (-not (Test-Path $man)) { return $null }
    try {
        $j = Get-Content $man -Raw -Encoding UTF8 | ConvertFrom-Json
        $layer = $j.layers | Where-Object { $_.mediaType -like '*model*' } | Select-Object -First 1
        if (-not $layer -or -not $layer.digest) { return $null }
        $blob = "$B\models\blobs\$($layer.digest.Replace(':', '-'))"
        if (Test-Path $blob) { return $blob }
    } catch { }
    return $null
}

# 선택형 가속 엔진(llama-server N-gram 추측 디코딩): 실행 파일과 모델 블롭이 모두 있을 때만 사용, 없으면 Ollama 로 폴백
$useLlama = $false
$llamaExe = "$B\llama\llama-server.exe"
$llamaBlob = $null
if ($env:LOCAL_AI_ENGINE -eq 'llamacpp') {
    if (Test-Path $llamaExe) { $llamaBlob = FindLlamaBlob }
    if ($llamaBlob) {
        $useLlama = $true
    } else {
        Write-Host 'llama-server.exe 또는 모델 파일을 찾지 못해 기본 Ollama 로 실행합니다.'
        $env:LOCAL_AI_ENGINE = 'ollama'
    }
}

if (-not (EngineUp)) {
    Get-Process ollama, llama-server -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$B*" } | Stop-Process -Force  # 멈춘 것 정리
    if ($useLlama) {
        $llamaArgs = @(
            '-m', "`"$llamaBlob`"",
            '--alias', 'gemma4:12b-it-qat',
            '--host', '127.0.0.1',
            '--port', '11434',
            '-c', $env:OLLAMA_CONTEXT_LENGTH,
            '-t', $env:LOCAL_AI_THREADS,
            '-tb', [string]$logicalCores,
            '-fa', 'on',
            '-ctk', 'q8_0',
            '-ctv', 'q8_0',
            '--cache-reuse', '256',
            '--spec-type', 'ngram-mod',
            '--spec-ngram-size-n', '12',
            '--draft-min', '4',
            '--draft-max', '16'
        )
        Start-Process $llamaExe -ArgumentList $llamaArgs -WindowStyle Hidden `
            -RedirectStandardOutput "$B\logs\llama.out.log" -RedirectStandardError "$B\logs\llama.log"
    } else {
        Start-Process "$B\ollama\ollama.exe" -ArgumentList 'serve' -WindowStyle Hidden `
            -RedirectStandardOutput "$B\logs\ollama.out.log" -RedirectStandardError "$B\logs\ollama.log"
    }
}
if (-not (Up 'http://127.0.0.1:11435/')) {
    Start-Process "$B\python\python.exe" -ArgumentList '-I', "`"$B\server\app.py`"" -WindowStyle Hidden -WorkingDirectory $B `
        -RedirectStandardOutput "$B\logs\web.out.log" -RedirectStandardError "$B\logs\web.log"
}
# 경량(Lite) 배포판 등에서 모델 파일이 아직 없으면 Ollama 가 뜬 직후 자동 다운로드한다
$modelMan = "$B\models\manifests\registry.ollama.ai\library\gemma4\12b-it-qat"
if ((-not $useLlama) -and (-not (Test-Path $modelMan))) {
    for ($w = 0; $w -lt 30; $w++) {
        if (EngineUp) { break }
        Start-Sleep -Milliseconds 500
    }
    if (EngineUp) {
        Write-Host 'AI 모델(gemma4:12b-it-qat, 약 7GB)이 없어 자동 다운로드를 시작합니다...'
        & "$B\ollama\ollama.exe" pull gemma4:12b-it-qat
    }
}
Write-Host "로컬 AI를 켜는 중입니다… (엔진: $($env:LOCAL_AI_ENGINE), 스레드: $($env:LOCAL_AI_THREADS), 컨텍스트: $($env:OLLAMA_CONTEXT_LENGTH))"
for ($i = 0; $i -lt 60; $i++) {
    if ((EngineUp) -and (Up 'http://127.0.0.1:11435/')) {
        Start-Process 'http://127.0.0.1:11435/'
        exit 0
    }
    Start-Sleep -Milliseconds 500
}
Write-Host '켜지 못했습니다. logs 폴더의 ollama.log(또는 llama.log), web.log 를 확인하세요.'
Read-Host '엔터를 누르면 닫힙니다'
exit 1
