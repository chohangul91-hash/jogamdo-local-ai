# 조감도 폐쇄망 잠금(윈도우 방화벽): 이 폴더의 휴대용 프로그램(파이썬·Node·Ollama·llama-server)이
# 이 PC 밖(루프백 127.0.0.1·::1 이외)으로 연결하지 못하게 아웃바운드 차단 규칙을 만든다.
# 사용: firewall.ps1 on | off | status   (on·off 는 관리자 권한이 필요해 스스로 권한 상승을 요청한다)
# 주의: 경량(Lite) 번들은 첫 실행 때 모델을 온라인에서 받으므로, 모델을 받은 뒤에 켤 것.
#       규칙은 프로그램 경로 기준이라 폴더를 옮기면 다시 켜야 한다.
param([ValidateSet('on', 'off', 'status')][string]$Mode = 'status')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$B = Split-Path -Parent $MyInvocation.MyCommand.Path
$Group = 'JoGamDo 폐쇄망 잠금'
# 휴대용 런타임 폴더(python·node·ollama·llama) 아래의 모든 .exe 를 동적으로 수집한다
# (pythonw.exe, ollama\lib\ollama\llama-server.exe 등 하위 실행파일 누락 방지)
$ProgramDirs = @('python', 'node', 'ollama', 'llama')
# 루프백은 규칙 대상에서 뺀다(조감도 서버·Ollama·브라우저가 이 PC 안에서 주고받는 통신은 그대로 둔다)
$Remote = @('0.0.0.0-126.255.255.255', '128.0.0.0-255.255.255.255', '::', '::2-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff')

function Get-TargetPrograms {
    $prefix = $B.TrimEnd('\', '/') + '\'
    $found = @()
    foreach ($dir in $ProgramDirs) {
        $root = Join-Path $B $dir
        if (-not (Test-Path -LiteralPath $root)) { continue }
        foreach ($f in (Get-ChildItem -LiteralPath $root -Filter '*.exe' -Recurse -File -ErrorAction SilentlyContinue)) {
            $rel = if ($f.FullName.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) {
                $f.FullName.Substring($prefix.Length)
            } else { $f.FullName }
            $found += $rel
        }
    }
    return @($found | Sort-Object -Unique)
}

function Test-Admin {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    return (New-Object Security.Principal.WindowsPrincipal $id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Get-LockState {
    $rules = @(Get-NetFirewallRule -Group $Group -ErrorAction SilentlyContinue | Where-Object { $_.Enabled -eq 'True' })
    $present = @(Get-TargetPrograms)
    $covered = @()
    foreach ($r in $rules) {
        $app = ($r | Get-NetFirewallApplicationFilter).Program
        foreach ($p in $present) { if ($app -eq (Join-Path $B $p)) { $covered += $p } }
    }
    $missing = @($present | Where-Object { $covered -notcontains $_ })
    return [pscustomobject]@{ Present = $present; Missing = $missing; Rules = $rules.Count }
}

if ($Mode -ne 'status' -and -not (Test-Admin)) {
    Start-Process powershell -Verb RunAs -Wait -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"", $Mode)
    exit
}

if ($Mode -eq 'on') {
    Get-NetFirewallRule -Group $Group -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    foreach ($p in (Get-TargetPrograms)) {
        $full = Join-Path $B $p
        if (-not (Test-Path -LiteralPath $full)) { continue }
        New-NetFirewallRule -Group $Group -DisplayName "$Group - $p" -Direction Outbound -Action Block `
            -Program $full -RemoteAddress $Remote -Profile Any | Out-Null
        Write-Host "[켜짐] $p 외부 연결 차단"
    }
} elseif ($Mode -eq 'off') {
    Get-NetFirewallRule -Group $Group -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    Write-Host '[꺼짐] 폐쇄망 잠금 규칙을 모두 지웠습니다.'
}

$s = Get-LockState
# 설치 점검(check.ps1)이 이 줄을 받아 쓰므로 Write-Output 으로 낸다
if ($s.Present.Count -gt 0 -and $s.Missing.Count -eq 0) {
    Write-Output "폐쇄망 잠금: 켜짐 (프로그램 $($s.Present.Count)개, 규칙 $($s.Rules)개)"
} else {
    Write-Output "폐쇄망 잠금: 꺼짐 또는 일부만 적용 (차단 안 된 프로그램: $($s.Missing -join ', '))"
}
if ($Mode -ne 'status') { Read-Host '엔터를 누르면 닫힙니다' | Out-Null }
