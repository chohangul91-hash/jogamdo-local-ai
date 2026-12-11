#!/bin/zsh
# 상시 점검(CI) 진입점: 커밋 훅(.githooks/pre-commit)·푸시 훅·GitHub Actions 가 모두 이 스크립트 하나를 부른다.
#   1) 배포 전 점검 scripts/preflight.sh (문법·kordoc·잠금 파일·바이너리 해시·스킬·오프라인 잠금·회귀 시험)
#   2) 배포 전 리뷰(2026-12) 결함 재현기: 원문 훼손·데이터 소실·주입(R1~R4), 원문 대조 반례(CE 9건) — 모두 0건이어야 통과
#   3) 오프라인 잠금 우회 실측: scripts/regress/guard_baseline.json 에 없는 새 우회 경로가 생기면 실패
#   4) (선택) --bundle <zip> [--lite]: 윈도우 번들 산출물 검사(보고서·해시 목록)
# 하나라도 실패하면 종료 코드 1. 사용법: ./scripts/ci.sh [--bundle dist/JoGamDo-Windows.zip [--lite]]
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
BUNDLE="" ; LITE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --bundle) BUNDLE="${2:-}"; shift 2 ;;
    --lite) LITE="--lite"; shift ;;
    *) echo "알 수 없는 옵션: $1" >&2; exit 2 ;;
  esac
done

fail() { echo "[CI 실패] $1" >&2; exit 1; }

echo "=== CI 1/4 배포 전 점검(preflight) ==="
./scripts/preflight.sh || fail "배포 전 점검(scripts/preflight.sh)"

echo "=== CI 2/4 리뷰 결함 재현기(0건이어야 통과) ==="
python3 -I -B scripts/regress/repro_integrity.py "$ROOT" || fail "원문 훼손·데이터 소실·주입 결함이 다시 재현됨(scripts/regress/repro_integrity.py)"
node scripts/regress/verifier_counterexamples.mjs "$ROOT" || fail "원문 대조 검증기 반례가 다시 재현됨(scripts/regress/verifier_counterexamples.mjs)"

echo "=== CI 3/4 오프라인 잠금 우회 실측(기준선 대비) ==="
python3 -I -B scripts/regress/guard_probe.py "$ROOT" --baseline scripts/regress/guard_baseline.json || fail "오프라인 잠금에 새 우회 경로가 생김(scripts/regress/guard_probe.py)"

echo "=== CI 4/4 번들 산출물 검사 ==="
if [ -n "$BUNDLE" ]; then
  python3 -I -B scripts/check_bundle.py "$BUNDLE" ${LITE:+$LITE} || fail "번들 산출물 검사($BUNDLE.report.txt 확인)"
else
  echo "  건너뜀(--bundle <zip> 을 주면 검사). make_windows_bundle.sh 는 zip 을 만들 때마다 따로 검사한다."
fi

echo "✅ CI 전체 통과"
