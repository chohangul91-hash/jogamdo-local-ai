#!/bin/zsh
# 조사·감사 스킬(kr-investigator-skills)의 정해진 릴리스를 vendor/kr-investigator-skills/ 에 통째로 복사한다.
# 네트워크를 쓰지 않는다: 이 PC에 받아 둔 스킬 저장소의 git 태그에서 바로 꺼낸다(새 태그는 인터넷이 되는 곳에서 미리 git fetch --tags).
# 복사한 파일의 SHA-256 목록(SHA256SUMS)과 버전(VERSION)을 함께 남기고, scripts/preflight.sh 가 이 목록으로 동봉본을 대조한다.
# 사용법: ./scripts/sync_skills.sh <스킬 저장소 경로> <태그>     예: ./scripts/sync_skills.sh ../kr-investigator-skills v0.1.2
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC_REPO="$1"
TAG="$2"
if [ -z "$SRC_REPO" ] || [ -z "$TAG" ]; then
  echo "사용법: $0 <스킬 저장소 경로> <태그>   예: $0 ../kr-investigator-skills v0.1.2" >&2
  exit 2
fi
if ! COMMIT="$(git -C "$SRC_REPO" rev-parse --verify -q "refs/tags/$TAG^{commit}")"; then
  echo "[실패] $SRC_REPO 에서 태그 $TAG 를 찾지 못했습니다. 릴리스 태그만 동봉합니다(인터넷이 되는 PC에서 git fetch --tags 후 다시 실행)." >&2
  exit 1
fi

VENDOR="$ROOT/vendor"
DEST="$VENDOR/kr-investigator-skills"
mkdir -p "$VENDOR"
STAGE="$(mktemp -d "$VENDOR/.sync-XXXXXX")"
trap 'rm -rf "$STAGE"' EXIT

# 배포에 필요한 것만 꺼낸다(스킬·문서·가상사건 예시·회귀 테스트). CI 설정 등은 넣지 않는다.
git -C "$SRC_REPO" archive --format=tar "$COMMIT" LICENSE README.md SECURITY.md skills examples tests | tar -x -C "$STAGE"

python3 -I - "$STAGE" "$TAG" "$COMMIT" <<'PY'
import hashlib, os, sys, time, unicodedata
stage, tag, commit = sys.argv[1:4]
rows = []
for dirpath, dirnames, filenames in os.walk(stage):
    dirnames.sort()
    for n in sorted(filenames):
        full = os.path.join(dirpath, n)
        rel = unicodedata.normalize('NFC', os.path.relpath(full, stage).replace(os.sep, '/'))
        with open(full, 'rb') as f:
            rows.append((rel, hashlib.sha256(f.read()).hexdigest()))
rows.sort()
with open(os.path.join(stage, 'SHA256SUMS'), 'w', encoding='utf-8', newline='\n') as f:
    for rel, h in rows:
        f.write('%s  %s\n' % (h, rel))
with open(os.path.join(stage, 'VERSION'), 'w', encoding='utf-8', newline='\n') as f:
    f.write('name=kr-investigator-skills\n')
    f.write('tag=%s\ncommit=%s\nsynced=%s\nfiles=%d\n' % (tag, commit, time.strftime('%Y-%m-%d'), len(rows)))
print('  파일 %d개 체크섬 기록' % len(rows))
PY

rm -rf "$DEST"
mv "$STAGE" "$DEST"
trap - EXIT
echo "OK: kr-investigator-skills $TAG ($COMMIT) → vendor/kr-investigator-skills"
