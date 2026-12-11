#!/bin/zsh
# JoGamDo 윈도우 배포 번들 생성 스크립트
# - 기본(오프라인 풀 번들): 코드·양식·설정 + win_dl 런타임 + gemma4:12b-it-qat 모델 포함
# - 경량(--lite 또는 BUNDLE_MODE=lite): 모델 제외 (첫 실행 시 온라인에서 자동 다운로드)
# 사용 예:
#   ./make_windows_bundle.sh              # 오프라인 풀 번들 → dist/JoGamDo-Windows.zip
#   ./make_windows_bundle.sh --lite       # 모델 제외 경량 번들 → dist/JoGamDo-Windows-Lite.zip
set -e
SRC="$(cd "$(dirname "$0")" && pwd)"
LITE=0
if [ "$1" = "--lite" ] || [ "${BUNDLE_MODE:-}" = "lite" ]; then
  LITE=1
fi

DL="${WIN_DL_DIR:-$SRC/win_dl}"
DEFAULT_OUT="$SRC/dist/JoGamDo-Windows"
[ "$LITE" = "1" ] && DEFAULT_OUT="$SRC/dist/JoGamDo-Windows-Lite"
OUT="${OUT_DIR:-$DEFAULT_OUT}"
MODEL_NS="gemma4"; MODEL_TAG="12b-it-qat"

if [ "${SKIP_PREFLIGHT:-0}" != "1" ] && [ -x "$SRC/scripts/preflight.sh" ]; then
  echo "0/6 배포 전 자동 점검(preflight.sh)"
  "$SRC/scripts/preflight.sh"
fi

mkdir -p "$OUT"/{logs,outputs,data/regs,samples,config}

echo "1/6 Ollama(윈도우, NVIDIA·AMD 그래픽 파일 제외)"
if [ ! -f "$OUT/ollama/ollama.exe" ] && [ -f "$DL/ollama-windows-amd64.zip" ]; then
  mkdir -p "$OUT/ollama"
  unzip -q -o "$DL/ollama-windows-amd64.zip" -d "$OUT/ollama" -x 'lib/ollama/cuda_*' 'lib/ollama/rocm*' 'lib/ollama/vulkan*' 'lib/ollama/mlx*'
fi
if [ -f "$DL/llama-bin-win-cpu-x64.zip" ] && [ ! -f "$OUT/llama/llama-server.exe" ]; then
  echo "1b/6 llama-server(선택형 N-gram 추측 디코딩, CPU 전용)"
  mkdir -p "$OUT/llama"
  unzip -q -o "$DL/llama-bin-win-cpu-x64.zip" -d "$OUT/llama"
fi

echo "2/6 파이썬·Node(휴대용)"
if [ ! -f "$OUT/python/python.exe" ] && [ -f "$DL/python-3.12.10-embed-amd64.zip" ]; then
  mkdir -p "$OUT/python"; unzip -q -o "$DL/python-3.12.10-embed-amd64.zip" -d "$OUT/python"
fi
if [ ! -f "$OUT/node/node.exe" ] && [ -f "$DL/node-v26.13.0-win-x64.zip" ]; then
  T=$(mktemp -d); unzip -q "$DL/node-v26.13.0-win-x64.zip" -d "$T"
  rm -rf "$OUT/node"; mv "$T"/node-v26.13.0-win-x64 "$OUT/node"; rm -rf "$T"
fi
if [ -d "$SRC/mcp/node_modules/kordoc" ]; then
  mkdir -p "$OUT/mcp"
  rsync -a --delete "$SRC/mcp/node_modules/" "$OUT/mcp/node_modules/"
  [ -f "$SRC/mcp/package.json" ] && cp "$SRC/mcp/package.json" "$OUT/mcp/"
  [ -f "$SRC/mcp/package-lock.json" ] && cp "$SRC/mcp/package-lock.json" "$OUT/mcp/"
elif [ ! -d "$OUT/mcp/node_modules/kordoc" ] && [ -d "$DL/mcp/node_modules" ]; then
  mkdir -p "$OUT/mcp"; cp -R "$DL/mcp/node_modules" "$OUT/mcp/"
fi

# kordoc 버전·HWP 변환(to-hwpx) 빌드 게이트 — 구버전/누락 번들 출하 차단
if [ -f "$OUT/mcp/node_modules/kordoc/package.json" ]; then
  KVER=$(python3 -I -c "import json,sys; print(json.load(open(sys.argv[1])).get('version','0.0.0'))" "$OUT/mcp/node_modules/kordoc/package.json")
  python3 -I - "$KVER" <<'PY'
import sys
ver = tuple(int(x) for x in sys.argv[1].split('.')[:3])
if ver < (4, 25, 56):
    sys.stderr.write(f"[차단] 번들 kordoc 버전이 너무 낮습니다({sys.argv[1]} < 4.25.56). cd mcp && npm install kordoc@latest 후 다시 실행하세요.\n")
    sys.exit(1)
print(f"  kordoc {sys.argv[1]} (to-hwpx 지원 확인)")
PY
  if ! grep -q "to-hwpx" "$OUT/mcp/node_modules/kordoc/dist/cli.js" 2>/dev/null; then
    echo "[차단] 번들 kordoc CLI에 to-hwpx 명령이 없습니다. kordoc을 최신 버전으로 업데이트하세요." >&2
    exit 1
  fi
  # 압축이 덜 풀린 설치(SDK dist 누락)는 버전 검사로 안 잡히므로 MCP 진입점 파일을 직접 확인한다
  if [ ! -f "$OUT/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.js" ]; then
    echo "[차단] 번들 mcp/node_modules 의 MCP SDK가 손상되었습니다(dist 없음). cd mcp && npm ci --ignore-scripts 후 다시 실행하세요." >&2
    exit 1
  fi
fi

echo "3/6 코드·화면·양식·기관 설정"
mkdir -p "$OUT/server" "$OUT/web" "$OUT/templates" "$OUT/config"
for f in agency.py app.py offline_guard.py mcp.py hwpx.py regs.py redact.py dismiss.py templates_mgr.py skills.py; do cp "$SRC/server/$f" "$OUT/server/"; done
rsync -a --delete "$SRC/web/" "$OUT/web/"
rsync -a --delete "$SRC/templates/" "$OUT/templates/"
rsync -a --delete "$SRC/config/" "$OUT/config/"
rsync -a --delete "$SRC/samples/" "$OUT/samples/"
# 조사·감사 스킬(kr-investigator-skills) 동봉본: 폐쇄망 PC에서 그대로 쓰도록 통째로 넣는다
if [ ! -f "$SRC/vendor/kr-investigator-skills/VERSION" ]; then
  echo "[차단] vendor/kr-investigator-skills 가 없습니다. ./scripts/sync_skills.sh <스킬 저장소 경로> <태그> 를 먼저 실행하세요." >&2
  exit 1
fi
mkdir -p "$OUT/vendor"
rsync -a --delete --exclude '__pycache__' --exclude '.DS_Store' "$SRC/vendor/kr-investigator-skills/" "$OUT/vendor/kr-investigator-skills/"

echo "4/6 윈도우 PowerShell 스크립트(UTF-8 BOM)"
bom() {
  if [ "$(head -c 3 "$1" | od -An -tx1 | tr -d ' \n')" = 'efbbbf' ]; then
    cp "$1" "$2"
  else
    printf '\xef\xbb\xbf' > "$2"
    cat "$1" >> "$2"
  fi
}
bom "$SRC/server/winredact.ps1" "$OUT/server/winredact.ps1"
for f in start.ps1 stop.ps1 check.ps1; do bom "$SRC/win/$f" "$OUT/$f"; done
cp "$SRC/win/"*.bat "$OUT/"
bom "$SRC/win/README.txt" "$OUT/사용 안내.txt"

cat > "$OUT/data/mcp.json" <<'JSON'
{
  "servers": {
    "kordoc": {
      "label": "한국 문서 읽기 (kordoc)",
      "description": "HWP·HWPX·PDF·워드·엑셀 문서를 읽고 비교",
      "command": "{BASE}/node/node.exe",
      "args": ["{BASE}/mcp/node_modules/kordoc/dist/cli.js", "mcp"],
      "env": {"KORDOC_OFFLINE": "1", "KORDOC_ROOT": "{HOME}"},
      "confirm": true,
      "tools": {"parse_document": ["file_path"], "compare_documents": null, "lint_document": ["file_path", "text"]}
    }
  }
}
JSON

if [ "$LITE" = "1" ]; then
  echo "5/6 모델 건너뜀 (--lite 모드: 첫 실행 시 온라인에서 자동 다운로드)"
else
  echo "5/6 모델 $MODEL_NS:$MODEL_TAG"
  MAN="$SRC/models/manifests/registry.ollama.ai/library/$MODEL_NS/$MODEL_TAG"
  if [ -f "$MAN" ]; then
    mkdir -p "$OUT/models/manifests/registry.ollama.ai/library/$MODEL_NS" "$OUT/models/blobs"
    cp "$MAN" "$OUT/models/manifests/registry.ollama.ai/library/$MODEL_NS/$MODEL_TAG"
    python3 -c "
import json,sys; m=json.load(open(sys.argv[1]))
for l in [m['config']]+m['layers']: print(l['digest'].replace(':','-'))" "$MAN" | while read b; do
      if [ ! -f "$OUT/models/blobs/$b" ] || [ $(stat -f%z "$OUT/models/blobs/$b") -ne $(stat -f%z "$SRC/models/blobs/$b") ]; then
        caffeinate -i cp "$SRC/models/blobs/$b" "$OUT/models/blobs/$b"
      fi
    done
  else
    echo "  [안내] 로컬 모델 매니페스트($MAN)가 없어 모델을 건너뜁니다."
  fi
fi

echo "6/6 압축 파일 만들기(윈도우 한글 파일명 UTF-8 호환)"
caffeinate -i python3 -I - "$OUT" "$OUT.zip" <<'PY'
import os, sys, zipfile, unicodedata
src, out = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(out + '.part', 'w', allowZip64=True) as z:
    for root, dirs, files in os.walk(src):
        rel = os.path.relpath(root, src)
        dirs[:] = sorted(d for d in dirs if not d.startswith('.') and not (rel == '.' and d in ('data', 'logs', 'outputs')))
        for f in sorted(files):
            if f.startswith('._') or f == '.DS_Store':
                continue
            full = os.path.join(root, f)
            arc = unicodedata.normalize('NFC', os.path.normpath(os.path.join('JoGamDo', rel, f)))
            big = os.path.getsize(full) > 50_000_000 or f.endswith(('.zip', '.dll', '.exe', '.pyd'))
            z.write(full, arc, compress_type=zipfile.ZIP_STORED if big else zipfile.ZIP_DEFLATED)
    for d in ('data', 'logs', 'outputs'):
        z.writestr(zipfile.ZipInfo('JoGamDo/%s/' % d), '')
    # data/ 는 이 폴더에서 시험 실행한 대화 기록이 섞일 수 있어 통째로 빼고, 번들 기본 도구 설정만 넣는다
    conf = os.path.join(src, 'data', 'mcp.json')
    if os.path.isfile(conf):
        z.write(conf, 'JoGamDo/data/mcp.json')
    names = set(z.namelist())
need = ['JoGamDo/data/mcp.json', 'JoGamDo/mcp/node_modules/kordoc/dist/cli.js',
        'JoGamDo/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.js']
missing = [n for n in need if n not in names]
if missing:
    os.remove(out + '.part')
    sys.stderr.write('[차단] 압축 파일에 필수 파일이 없습니다: %s\n' % ', '.join(missing))
    sys.exit(1)
os.replace(out + '.part', out)
print('압축 파일:', out, round(os.path.getsize(out) / 1e9, 2), 'GB')
PY
