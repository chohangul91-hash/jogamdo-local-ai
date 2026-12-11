#!/bin/zsh
# macOS 하단 Dock 에 [조감도](켜기) 와 [조감도 끄기](끄기) 아이콘을 한 번에 등록한다.
# 중복 등록을 방지하며, 앱 경로가 바뀌었으면 기존 Dock 항목을 새 경로로 갱신한다.
set -eu

BASE="$(cd "$(dirname "$0")" && pwd)"
TEST_PLIST=""

# 시험용 옵션: --plist <파일> 을 주면 실제 사용자 Dock 을 건드리지 않고 지정한 plist 파일만 변환한다
while [ "$#" -gt 0 ]; do
  case "$1" in
    --plist)
      if [ "$#" -lt 2 ]; then
        echo "오류: --plist 뒤에 파일 경로를 지정해 주세요." >&2
        exit 2
      fi
      TEST_PLIST="$2"
      shift 2
      ;;
    --base)
      if [ "$#" -lt 2 ]; then
        echo "오류: --base 뒤에 폴더 경로를 지정해 주세요." >&2
        exit 2
      fi
      BASE="$2"
      shift 2
      ;;
    -h|--help)
      echo "사용법: ./install_mac_dock.sh [--plist <시험용_plist>] [--base <폴더>]"
      exit 0
      ;;
    *)
      echo "알 수 없는 옵션: $1" >&2
      exit 2
      ;;
  esac
done

START_APP="$BASE/조감도.app"
STOP_APP="$BASE/조감도 끄기.app"

if [ -z "$TEST_PLIST" ]; then
  if [ ! -d "$START_APP" ] || [ ! -d "$STOP_APP" ]; then
    echo "오류: 이 폴더($BASE)에서 앱 번들을 찾지 못했습니다." >&2
    echo "  필요한 앱: 조감도.app / 조감도 끄기.app" >&2
    exit 1
  fi

  echo "[1/3] 실행 권한 부여·격리 속성 제거·로컬 서명 적용 중..."
  [ -f "$BASE/launch.sh" ] && chmod +x "$BASE/launch.sh"
  [ -f "$BASE/stop.sh" ] && chmod +x "$BASE/stop.sh"
  chmod +x "$START_APP/Contents/MacOS/launcher" "$STOP_APP/Contents/MacOS/stopper"

  # 외장 SSD(exFAT) 등에서는 일부 확장 속성이 없을 수 있으므로 실패해도 계속 진행한다
  xattr -cr "$START_APP" "$STOP_APP" 2>/dev/null || true
  # 문자 인식·PDF 보조 바이너리도 격리 속성이 남아 있으면 실행 즉시 종료(-9)된다
  for b in imgocr pdftext pdfredact; do
    if [ -f "$BASE/server/$b" ]; then
      chmod +x "$BASE/server/$b"
      xattr -d com.apple.quarantine "$BASE/server/$b" 2>/dev/null || true
    fi
  done

  codesign --force --deep -s - "$START_APP"
  codesign --force --deep -s - "$STOP_APP"

  # LaunchServices 아이콘 캐시를 갱신해 새 아이콘이 즉시 반영되게 한다
  LSREG="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
  if [ -x "$LSREG" ]; then
    "$LSREG" -f "$START_APP" "$STOP_APP" >/dev/null 2>&1 || true
  fi
fi

# Dock plist 준비 (실제 실행 시에는 cfprefsd 캐시와 맞추기 위해 defaults export/import 사용)
TMP_PLIST=""
cleanup() {
  if [ -n "$TMP_PLIST" ] && [ -f "$TMP_PLIST" ]; then
    rm -f "$TMP_PLIST"
  fi
}
trap cleanup EXIT

if [ -n "$TEST_PLIST" ]; then
  TARGET_PLIST="$TEST_PLIST"
else
  echo "[2/3] macOS Dock 설정(com.apple.dock)에 두 앱을 등록하는 중..."
  TMP_PLIST="$(mktemp "${TMPDIR:-/tmp}/localllm_dock.XXXXXX.plist")"
  if ! defaults export com.apple.dock "$TMP_PLIST" 2>/dev/null; then
    DOCK_FILE="$HOME/Library/Preferences/com.apple.dock.plist"
    if [ -f "$DOCK_FILE" ]; then
      cp "$DOCK_FILE" "$TMP_PLIST"
    else
      echo "오류: macOS Dock 설정 파일을 읽지 못했습니다." >&2
      exit 1
    fi
  fi
  TARGET_PLIST="$TMP_PLIST"
fi

# /usr/bin/python3 -I 표준 라이브러리(plistlib)로 중복 없이 persistent-apps 를 갱신한다
/usr/bin/python3 -I - "$TARGET_PLIST" "$START_APP" "$STOP_APP" <<'PYEOF'
import os
import plistlib
import sys
import unicodedata
import urllib.parse

plist_path, start_app, stop_app = sys.argv[1], sys.argv[2], sys.argv[3]

START_ID = "io.jogamdo.app.start"
STOP_ID = "io.jogamdo.app.stop"
START_LABEL = "조감도"
STOP_LABEL = "조감도 끄기"
START_BASENAME = "조감도.app"
STOP_BASENAME = "조감도 끄기.app"


def nfc(s):
    return unicodedata.normalize("NFC", s or "")


def make_tile(app_path, label, bundle_id):
    # macOS Dock file-tile 규격: 앱 번들은 끝에 '/' 를 붙이고 UTF-8 퍼센트 인코딩한 file:// URL 사용
    norm_path = os.path.abspath(app_path).rstrip("/") + "/"
    url_str = "file://" + urllib.parse.quote(norm_path, safe="/")
    return {
        "tile-data": {
            "file-data": {
                "_CFURLString": url_str,
                "_CFURLStringType": 15,
            },
            "file-label": label,
            "bundle-identifier": bundle_id,
            "file-type": 41,
        },
        "tile-type": "file-tile",
    }


def match_kind(item):
    if not isinstance(item, dict):
        return None
    td = item.get("tile-data")
    if not isinstance(td, dict):
        return None

    bid = td.get("bundle-identifier") or ""
    if bid == START_ID:
        return "start"
    if bid == STOP_ID:
        return "stop"

    label = nfc(td.get("file-label"))
    if label == START_LABEL:
        return "start"
    if label == STOP_LABEL:
        return "stop"

    fd = td.get("file-data")
    if isinstance(fd, dict):
        raw_url = fd.get("_CFURLString") or ""
        if raw_url:
            parsed = urllib.parse.urlparse(raw_url)
            path_part = urllib.parse.unquote(parsed.path if parsed.scheme else raw_url)
            base = nfc(os.path.basename(path_part.rstrip("/")))
            if base == START_BASENAME:
                return "start"
            if base == STOP_BASENAME:
                return "stop"
    return None


with open(plist_path, "rb") as f:
    data = plistlib.load(f)

apps = data.get("persistent-apps")
if not isinstance(apps, list):
    apps = []

start_tile = make_tile(start_app, START_LABEL, START_ID)
stop_tile = make_tile(stop_app, STOP_LABEL, STOP_ID)

new_apps = []
start_idx = None
stop_idx = None
start_status = "added"
stop_status = "added"
removed_dups = 0

for item in apps:
    kind = match_kind(item)
    if kind == "start":
        if start_idx is None:
            start_idx = len(new_apps)
            new_apps.append(start_tile)
            start_status = "updated"
        else:
            removed_dups += 1
    elif kind == "stop":
        if stop_idx is None:
            stop_idx = len(new_apps)
            new_apps.append(stop_tile)
            stop_status = "updated"
        else:
            removed_dups += 1
    else:
        new_apps.append(item)

# 두 앱이 나란히 놓이도록 없는 항목을 짝 옆(또는 맨 뒤)에 추가한다
if start_idx is None and stop_idx is None:
    new_apps.append(start_tile)
    new_apps.append(stop_tile)
elif start_idx is not None and stop_idx is None:
    new_apps.insert(start_idx + 1, stop_tile)
elif start_idx is None and stop_idx is not None:
    new_apps.insert(stop_idx, start_tile)

data["persistent-apps"] = new_apps

tmp_out = plist_path + ".new"
with open(tmp_out, "wb") as f:
    plistlib.dump(data, f, fmt=plistlib.FMT_BINARY)
os.replace(tmp_out, plist_path)

print(f"  - [{START_LABEL}]: {start_status} -> {start_tile['tile-data']['file-data']['_CFURLString']}")
print(f"  - [{STOP_LABEL}]: {stop_status} -> {stop_tile['tile-data']['file-data']['_CFURLString']}")
if removed_dups:
    print(f"  - 기존 중복 항목 {removed_dups}개 정리 완료")
PYEOF

if [ -n "$TEST_PLIST" ]; then
  echo "시험용 plist 갱신 완료: $TEST_PLIST"
  exit 0
fi

echo "[3/3] Dock 새로고침 중..."
defaults import com.apple.dock "$TMP_PLIST"
killall Dock

echo ""
echo "완료! macOS 하단 Dock에 아래 두 아이콘이 나란히 등록되었습니다."
echo "  1) [조감도]      : 조감도 서버·Ollama 실행 후 대화창 열기"
echo "  2) [조감도 끄기] : 조감도·AI 서버 안전 종료"
