# 조감도(JoGamDo) 윈도우 CI 점검 — GitHub Actions windows-latest 러너에서 돈다.
# 주 배포 대상이 윈도우 번들인데 기존 CI(scripts/ci.sh)는 macOS 전용이라, 윈도우에서만 드러나는
# 경로 구분자·인코딩·PowerShell 문제를 커밋마다 잡기 위한 잡이다.
#
# scripts/ci.sh·preflight.sh 단계 중 윈도우 호환인 것만 이식했다. 제외한 단계와 이유:
#   - 맥 보조 바이너리 universal·해시 검사(lipo/vtool/shasum): macOS 전용 도구라 윈도우에서 의미 없음
#   - 쉘 스크립트 zsh 문법 검사: 윈도우 번들에 zsh 스크립트가 들어가지 않음
#   - 번들 MCP 도구 서버 기동 검사: 오프라인 잠금(NODE_OPTIONS) 주입 경로가 윈도우에서 미검증이라
#     첫 잡에서는 제외하고, 아래 단위 시험이 안정된 뒤 추가한다
#   - 양식 등록·출력 왕복: kordoc 상태 확인이 맥 경로 가정을 포함할 수 있어 제외(아래 kordoc 버전·변환 확인으로 대체)
#   - 동봉 스킬 회귀 테스트(run_tests.sh): bash 스크립트라 윈도우 러너에서 그대로 못 돌림(macOS 잡이 계속 검증)
#   - 번들 zip 산출물 검사(check_bundle.py): 번들 생성 자체가 macOS 스크립트라 산출물이 없음(구조 검사로 대체)
$ErrorActionPreference = 'Stop'
# 네이티브 명령(python·node)의 stderr 출력이 PowerShell 오류로 승격되지 않게 하고, 실패 판정은 종료 코드로만 한다.
if (Get-Variable -Name PSNativeCommandUseErrorActionPreference -ErrorAction SilentlyContinue) {
    $PSNativeCommandUseErrorActionPreference = $false
}
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root
$env:PYTHONDONTWRITEBYTECODE = '1'
$env:PYTHONUTF8 = '1'

function Step($name, $block) {
    Write-Host "=== [윈도우 CI] $name ==="
    $global:LASTEXITCODE = 0
    try {
        & $block
        if ($LASTEXITCODE -ne 0) { throw "종료 코드 $LASTEXITCODE" }
    } catch {
        Write-Host "[CI 실패] $name : $($_.Exception.Message)" -ForegroundColor Red
        exit 1
    }
    Write-Host "  OK: $name"
}

Step '1/7 파이썬 문법·서버 모듈 임포트' {
    $pyFiles = @(Get-ChildItem -Path server, scripts, scripts\regress -Filter *.py -File)
    foreach ($f in $pyFiles) {
        python -I -X utf8 -B -c 'import sys; compile(open(sys.argv[1], "rb").read(), sys.argv[1], "exec")' $f.FullName
        if ($LASTEXITCODE -ne 0) { throw "문법 오류: $($f.FullName)" }
    }
    python -I -X utf8 -B -c @'
import os, sys
sys.path.insert(0, os.path.join(os.getcwd(), 'server'))
import offline_guard, agency, app, mcp, hwpx, regs, redact, dismiss, templates_mgr, skills
assert os.path.isfile(app.NODE), 'app.NODE 없음: %s' % app.NODE
assert os.path.isfile(app.KORDOC_CLI), 'app.KORDOC_CLI 없음: %s (cd mcp && npm ci --ignore-scripts 필요)' % app.KORDOC_CLI
print('  서버 모듈 임포트 정상 (node: %s)' % app.NODE)
'@
}

Step '2/7 화면·시험 스크립트 문법(node --check)' {
    $jsFiles = @(Get-ChildItem -Path web -Filter *.js -File) +
               @(Get-ChildItem -Path scripts, scripts\regress -File | Where-Object { $_.Extension -in '.js', '.mjs' })
    foreach ($f in $jsFiles) {
        node --check $f.FullName
        if ($LASTEXITCODE -ne 0) { throw "문법 오류: $($f.FullName)" }
    }
    Write-Host "  JS 파일 $($jsFiles.Count)개 문법 정상"
}

Step '3/7 PowerShell 스크립트 구문·UTF-8 BOM' {
    # 실행하지 않고 파서로 구문만 검사한다. 윈도우 PowerShell 5.1은 BOM 없는 UTF-8 한글을 깨뜨리므로 BOM도 함께 본다.
    $psFiles = @(Get-ChildItem -Path win -Filter *.ps1 -File) + @(Get-Item server\winredact.ps1)
    foreach ($f in $psFiles) {
        $tokens = $null; $errors = $null
        [void][System.Management.Automation.Language.Parser]::ParseFile($f.FullName, [ref]$tokens, [ref]$errors)
        if ($errors -and $errors.Count -gt 0) {
            throw "PowerShell 구문 오류: $($f.Name) — $($errors[0].Message) (줄 $($errors[0].Extent.StartLineNumber))"
        }
        $bytes = [IO.File]::ReadAllBytes($f.FullName)
        if ($bytes.Length -lt 3 -or $bytes[0] -ne 0xEF -or $bytes[1] -ne 0xBB -or $bytes[2] -ne 0xBF) {
            throw "UTF-8 BOM 누락: $($f.FullName)"
        }
    }
    Write-Host "  PowerShell 파일 $($psFiles.Count)개 구문·BOM 정상"
}

Step '4/7 kordoc 버전·잠금 파일·HWP 변환 확인' {
    if (-not (Test-Path 'mcp\node_modules\kordoc\package.json')) {
        throw 'mcp\node_modules\kordoc 없음 — 워크플로의 npm ci 단계 확인 필요'
    }
    $pkg = Get-Content 'mcp\node_modules\kordoc\package.json' -Raw -Encoding UTF8 | ConvertFrom-Json
    if ([version]$pkg.version -lt [version]'4.25.56') { throw "kordoc 구버전($($pkg.version) < 4.25.56)" }
    Write-Host "  kordoc $($pkg.version)"
    python -I -X utf8 -B scripts\check_lockfile.py mcp
    if ($LASTEXITCODE -ne 0) { throw '잠금 파일 검사 실패(scripts/check_lockfile.py)' }
    $env:KORDOC_OFFLINE = '1'
    node mcp\node_modules\kordoc\dist\cli.js to-hwpx --help | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'kordoc to-hwpx 명령 미지원' }
}

Step '5/7 윈도우 번들 구조 검사' {
    # make_windows_bundle.sh 가 복사하는 파일이 저장소에 실제로 있고, 서버 파일이 번들 목록에서 빠지지 않았는지 본다.
    $required = @(
        'win\start.ps1', 'win\stop.ps1', 'win\check.ps1', 'win\firewall.ps1', 'win\README.txt',
        'server\winredact.ps1', 'server\node_offline_guard.cjs',
        'mcp\package.json', 'mcp\package-lock.json',
        'vendor\kr-investigator-skills\VERSION', 'vendor\kr-investigator-skills\SHA256SUMS',
        'templates\report.hwpx'
    )
    foreach ($rel in $required) {
        if (-not (Test-Path $rel)) { throw "번들 필수 파일 없음: $rel" }
    }
    if (-not (Get-ChildItem -Path win -Filter *.bat -File)) { throw 'win\*.bat 실행 파일이 없음' }
    $bundleSh = Get-Content 'make_windows_bundle.sh' -Raw -Encoding UTF8
    foreach ($f in Get-ChildItem -Path server -Filter *.py -File) {
        if ($bundleSh -notmatch [regex]::Escape($f.Name)) {
            throw "make_windows_bundle.sh에 누락된 서버 파일: $($f.Name)"
        }
    }
    # 맥 preflight [4/8]의 윈도우 관련 글자 검사를 그대로 가져온다.
    $winredact = Get-Content 'server\winredact.ps1' -Raw -Encoding UTF8
    if (-not $winredact.TrimEnd().EndsWith('[Environment]::Exit(0)')) {
        throw 'winredact.ps1 마지막의 [Environment]::Exit(0) 없음'
    }
    $start = Get-Content 'win\start.ps1' -Raw -Encoding UTF8
    if ($start -notmatch [regex]::Escape("`$env:OLLAMA_NO_CLOUD = '1'")) {
        throw 'win\start.ps1에 OLLAMA_NO_CLOUD=1 없음(Ollama가 켜질 때 바깥에 접속함)'
    }
    Write-Host '  번들 필수 파일·서버 파일 목록·종료 처리 정상'
}

Step '6/7 단위·회귀 시험(윈도우 호환분)' {
    $pyTests = @('test_state.py', 'test_hwpx.py', 'test_docx.py', 'test_regs.py', 'test_pipeline.py',
                 'test_bundle.py', 'test_review_20261217.py', 'test_security.py', 'test_ocr_clean.py')
    foreach ($t in $pyTests) {
        Write-Host "  -- scripts\$t"
        $out = python -I -X utf8 -B "scripts\$t" 2>&1
        if ($LASTEXITCODE -ne 0) { $out | Select-Object -Last 80 | Write-Host; throw "시험 실패: scripts\$t" }
    }
    $nodeTests = @('test_verifier.mjs', 'test_admission.mjs', 'test_gates.mjs',
                   'test_review_20261215.mjs', 'test_review_20261216.mjs', 'test_stall.mjs', 'test_qa_respondent.mjs', 'test_screen.mjs')
    foreach ($t in $nodeTests) {
        Write-Host "  -- scripts\$t"
        node "scripts\$t" $Root
        if ($LASTEXITCODE -ne 0) { throw "시험 실패: scripts\$t" }
    }
    Write-Host '  -- scripts\regress\repro_integrity.py'
    python -I -X utf8 -B scripts\regress\repro_integrity.py $Root
    if ($LASTEXITCODE -ne 0) { throw '리뷰 결함 재현기 실패(scripts/regress/repro_integrity.py)' }
    Write-Host '  -- scripts\regress\verifier_counterexamples.mjs'
    node scripts\regress\verifier_counterexamples.mjs $Root
    if ($LASTEXITCODE -ne 0) { throw '원문 대조 반례 재현 실패(scripts/regress/verifier_counterexamples.mjs)' }
}

Step '7/7 오프라인 잠금 우회 실측(기준선 대비)' {
    python -I -X utf8 -B scripts\regress\guard_probe.py $Root --baseline scripts\regress\guard_baseline.json
    if ($LASTEXITCODE -ne 0) { throw '오프라인 잠금에 새 우회 경로가 생김(scripts/regress/guard_probe.py)' }
}

Write-Host '✅ 윈도우 CI 전체 통과'
