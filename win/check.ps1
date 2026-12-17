# 설치 점검: 각 부품이 이 PC에서 동작하는지 확인하고 결과를 logs\check.txt 에 남긴다(개인정보 없음)
$B = Split-Path -Parent $MyInvocation.MyCommand.Path
[Console]::OutputEncoding = [Text.Encoding]::UTF8          # node·파이썬 출력의 한글이 깨지지 않게
[System.Net.WebRequest]::DefaultWebProxy = New-Object System.Net.WebProxy  # 회사 프록시를 거치지 않고 이 PC 안으로
New-Item -ItemType Directory -Force -Path "$B\logs" | Out-Null
$log = "$B\logs\check.txt"
"점검 시각: $(Get-Date)" | Out-File $log -Encoding utf8
function Step($name, $block) {
    try { $r = & $block; $msg = "[통과] $name $r" } catch { $msg = "[실패] $name : $($_.Exception.Message)" }
    Write-Host $msg; $msg | Out-File $log -Append -Encoding utf8
}
Step '윈도우·CPU·메모리' {
    $os = Get-CimInstance Win32_OperatingSystem
    $cpus = @(Get-CimInstance Win32_Processor)
    $cpuName = (($cpus | Select-Object -First 1).Name -replace '\s+', ' ').Trim()
    $phys = [int]($cpus | Measure-Object -Property NumberOfCores -Sum).Sum
    $logical = [int]($cpus | Measure-Object -Property NumberOfLogicalProcessors -Sum).Sum
    $totGB = [math]::Round(([double]$os.TotalVisibleMemorySize * 1KB) / 1GB, 1)
    $freeGB = [math]::Round(([double]$os.FreePhysicalMemory * 1KB) / 1GB, 1)
    "$($os.Caption) / CPU: $cpuName (물리 ${phys}코어 · 논리 ${logical}스레드) / RAM 전체 ${totGB}GB · 여유 ${freeGB}GB"
}
Step '파이썬' { & "$B\python\python.exe" -c "import sys, http.server, zipfile, json; print(sys.version.split()[0])" }
Step 'Node(한글 문서 읽기)' { & "$B\node\node.exe" --version }
Step '한글 문서(hwpx) 읽기' {
    $t = & "$B\node\node.exe" "$B\mcp\node_modules\kordoc\dist\cli.js" "$B\templates\report.hwpx" 2>$null | Out-String
    if ($t -match '조사') { '양식 글자 읽힘' } else { throw '글자를 읽지 못함' }
}
Step 'kordoc 버전·HWP 변환(to-hwpx)' {
    $pkg = Get-Content "$B\mcp\node_modules\kordoc\package.json" -Raw -Encoding UTF8 | ConvertFrom-Json
    $v = [version]$pkg.version
    if ($v -lt [version]'4.25.56') { throw "kordoc 구버전($($pkg.version) < 4.25.56)" }
    $h = & "$B\node\node.exe" "$B\mcp\node_modules\kordoc\dist\cli.js" to-hwpx --help 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0) { throw 'to-hwpx 명령 미지원' }
    "kordoc $($pkg.version) (HWP→HWPX 자동 변환 지원)"
}
# kordoc 의 선택 기능(스캔 문서 문자 인식·인명 모델)이 쓰는 onnxruntime 은 Visual C++ 런타임이 있어야 뜬다.
# 없어도 한글 문서 읽기·변환과 조감도 자체 문자 인식은 정상이므로 실패가 아니라 안내로 남긴다.
$vcMissing = @('msvcp140.dll', 'msvcp140_1.dll', 'vcruntime140.dll', 'vcruntime140_1.dll') | Where-Object { -not (Test-Path "$env:WINDIR\System32\$_") }
$vcMsg = if ($vcMissing) { "[안내] Visual C++ 런타임 없음($($vcMissing -join ', ')): kordoc 선택 기능(스캔 문서 문자 인식·인명 모델)만 쓸 수 없고 나머지는 정상" } else { '[통과] Visual C++ 런타임 있음(kordoc 선택 기능 사용 가능)' }
Write-Host $vcMsg; $vcMsg | Out-File $log -Append -Encoding utf8
Step '윈도우 한국어 문자 인식(OCR)' {
    $pdf = "$B\samples\가상_진술조서.pdf"   # 글꼴 없는 이미지 전용 가상 스캔본(scripts/make_sample_pdf.swift 로 생성)
    if (-not (Test-Path -LiteralPath $pdf)) { throw "시험용 스캔 PDF 없음: $pdf" }
    Remove-Item -Recurse -Force "$B\logs\check_job" -ErrorAction SilentlyContinue
    powershell -NoProfile -ExecutionPolicy Bypass -File "$B\server\winredact.ps1" scan $pdf "$B\logs\check_job" 200 2>&1 | Out-Null
    $code = $LASTEXITCODE
    if (-not (Test-Path -LiteralPath "$B\logs\check_job\ocr.json")) { throw '문자 인식 결과(ocr.json)가 만들어지지 않음' }
    $j = Get-Content "$B\logs\check_job\ocr.json" -Raw -Encoding UTF8 | ConvertFrom-Json
    $n = ($j.pages[0].lines | Measure-Object).Count
    if ($n -lt 5) { throw "읽은 줄이 너무 적음($n)" }
    if ($code -ne 0) { throw ("글자는 읽었지만 프로그램이 비정상 종료함(코드 {0:X}) - 이 상태면 PDF 개인정보 가리기가 되지 않음" -f $code) }
    "줄 $n 개, 첫 줄: " + $j.pages[0].lines[0].text
}
Step '폐쇄망 잠금(윈도우 방화벽)' { (& "$B\firewall.ps1" status | Out-String).Trim() }
$activeEngine = 'ollama'
$cfgCtx = 32768
$cfgThreads = 0
try {
    $homeResp = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:11435/' -TimeoutSec 3
    $tokMatch = [regex]::Match($homeResp.Content, '<meta\s+name="local-ai-token"\s+content="([^"]+)"')
    if ($tokMatch.Success) {
        $cfg = Invoke-RestMethod -Uri 'http://127.0.0.1:11435/api/config' -Headers @{ 'X-Local-AI' = $tokMatch.Groups[1].Value } -TimeoutSec 3
        if ($cfg.engine) { $activeEngine = $cfg.engine }
        if ($cfg.ctx) { $cfgCtx = [int]$cfg.ctx }
        if ($cfg.threads) { $cfgThreads = [int]$cfg.threads }
    }
} catch { }
Step 'AI 엔진' {
    try {
        $v = Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/version' -TimeoutSec 5
        $tags = Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/tags' -TimeoutSec 5
        $script:activeEngine = 'ollama'
        $thrInfo = if ($cfgThreads -gt 0) { ", 스레드 $cfgThreads, ctx $cfgCtx" } else { '' }
        "활성 엔진: ollama $($v.version)$thrInfo / 모델: " + (($tags.models | ForEach-Object { $_.name }) -join ', ')
    } catch {
        $h = Invoke-RestMethod -Uri 'http://127.0.0.1:11434/health' -TimeoutSec 5
        $ms = Invoke-RestMethod -Uri 'http://127.0.0.1:11434/v1/models' -TimeoutSec 5
        $script:activeEngine = 'llamacpp'
        $thrInfo = if ($cfgThreads -gt 0) { ", 스레드 $cfgThreads, ctx $cfgCtx" } else { '' }
        "활성 엔진: llamacpp(N-gram 추측 디코딩, 상태 $($h.status))$thrInfo / 모델: " + (($ms.data | ForEach-Object { $_.id }) -join ', ')
    }
}
Step 'AI 응답 속도(짧은 질문)' {
    $sw = [Diagnostics.Stopwatch]::StartNew()
    if ($activeEngine -eq 'llamacpp') {
        $body = @{ model = 'gemma4:12b-it-qat'; messages = @(@{ role = 'user'; content = '대한민국의 수도는? 한 단어로.' }); max_tokens = 40; temperature = 0 } | ConvertTo-Json -Depth 4
        $r = Invoke-RestMethod -Uri 'http://127.0.0.1:11434/v1/chat/completions' -Method Post -Body ([Text.Encoding]::UTF8.GetBytes($body)) -ContentType 'application/json' -TimeoutSec 600
        $ans = ($r.choices[0].message.content).Trim()
        $tps = if ($r.timings -and $r.timings.predicted_per_second) { [math]::Round($r.timings.predicted_per_second, 1) } elseif ($r.usage -and $r.usage.completion_tokens -and $sw.Elapsed.TotalSeconds -gt 0) { [math]::Round($r.usage.completion_tokens / $sw.Elapsed.TotalSeconds, 1) } else { '?' }
        "엔진: llamacpp / 답: $ans / 초당 $tps 토큰 / 전체 $([math]::Round($sw.Elapsed.TotalSeconds))초"
    } else {
        $opts = @{ num_predict = 40; num_ctx = $cfgCtx }
        if ($cfgThreads -gt 0) { $opts['num_thread'] = $cfgThreads }
        $body = @{ model = 'gemma4:12b-it-qat'; prompt = '대한민국의 수도는? 한 단어로.'; stream = $false; think = $false; options = $opts } | ConvertTo-Json -Depth 4
        $r = Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/generate' -Method Post -Body ([Text.Encoding]::UTF8.GetBytes($body)) -ContentType 'application/json' -TimeoutSec 600
        $tps = if ($r.eval_duration) { [math]::Round($r.eval_count / ($r.eval_duration / 1e9), 1) } else { '?' }
        "엔진: ollama / 답: $($r.response.Trim()) / 초당 $tps 토큰 / 전체 $([math]::Round($sw.Elapsed.TotalSeconds))초(처음엔 모델 읽기 포함)"
    }
}
Write-Host ''
Write-Host "결과를 $log 에 저장했습니다. 이 내용을 알려 주세요."
Read-Host '엔터를 누르면 닫힙니다'
