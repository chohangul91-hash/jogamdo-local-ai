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
echo "2b/6 Node 모듈(윈도우 x64 전용 네이티브)"
# 맥의 mcp/node_modules 를 복사하면 맥용 sharp·onnxruntime 이 들어가고 윈도우용은 빠진다.
# 잠금 파일 그대로 윈도우 x64 대상으로 새로 설치하고(빌드 PC의 npm 캐시·인터넷 사용), 안 되면 win_dl 에 미리 받아 둔 윈도우용을 쓴다.
mkdir -p "$OUT/mcp"
if [ -d "$OUT/mcp/node_modules/kordoc" ] && [ -f "$OUT/mcp/package-lock.json" ] && cmp -s "$SRC/mcp/package-lock.json" "$OUT/mcp/package-lock.json" && cmp -s "$SRC/mcp/package.json" "$OUT/mcp/package.json"; then
  echo "  [안내] 기존 윈도우용 mcp/node_modules 유지 (package-lock.json 동일)"
else
  cp "$SRC/mcp/package.json" "$SRC/mcp/package-lock.json" "$OUT/mcp/"
  if ! (cd "$OUT/mcp" && npm ci --os=win32 --cpu=x64 --ignore-scripts --no-audit --no-fund --loglevel=error); then
    rm -rf "$OUT/mcp/node_modules"
    if [ -d "$DL/mcp/node_modules/kordoc" ]; then
      echo "  [안내] npm 설치 실패 → $DL/mcp/node_modules 사용"
      cp -R "$DL/mcp/node_modules" "$OUT/mcp/"
    else
      echo "[차단] 윈도우용 Node 모듈을 만들지 못했습니다. 인터넷 연결 후 다시 실행하거나, 윈도우 PC에서 'npm ci --ignore-scripts' 한 mcp/node_modules 를 $DL/mcp/ 에 넣으세요." >&2
      exit 1
    fi
  fi
fi
# onnxruntime-node 는 모든 운영체제용을 함께 싣고 온다(약 290MB). 윈도우 x64 것만 남긴다.
ORT="$OUT/mcp/node_modules/onnxruntime-node/bin/napi-v6"
[ -d "$ORT" ] && rm -rf "$ORT/darwin" "$ORT/linux" "$ORT/win32/arm64"
python3 -I - "$OUT/mcp/node_modules" <<'PY'
import glob, os, sys
root = sys.argv[1]
magic = {b'\xcf\xfa\xed\xfe': 'macOS', b'\xce\xfa\xed\xfe': 'macOS', b'\xca\xfe\xba\xbe': 'macOS', b'\x7fELF': 'Linux'}
bad = []
for d, _, files in os.walk(root):
    for f in files:
        p = os.path.join(d, f)
        if os.path.islink(p):
            continue
        with open(p, 'rb') as fh:
            kind = magic.get(fh.read(4))
        if kind:
            bad.append('%s(%s)' % (os.path.relpath(p, root), kind))
if bad:
    sys.stderr.write('[차단] 윈도우 번들 node_modules 에 다른 운영체제용 실행 파일이 있습니다: %s\n' % ', '.join(bad[:5]))
    sys.exit(1)
if not glob.glob(os.path.join(root, '@img', 'sharp-win32-x64', 'lib', 'sharp-win32-x64*.node')):
    sys.stderr.write('[차단] 윈도우용 sharp(@img/sharp-win32-x64)가 없습니다.\n')
    sys.exit(1)
print('  윈도우 x64 네이티브만 포함(sharp-win32-x64 확인, 맥·리눅스용 없음)')
PY

# 필수 실행 파일 게이트: win_dl 이 비어 있어도 앞 단계는 조용히 넘어가므로, 빠진 채 출하되지 않게 여기서 막는다
MISSING=""
for f in python/python.exe node/node.exe ollama/ollama.exe; do
  [ -f "$OUT/$f" ] || MISSING="$MISSING $f"
done
if [ -n "$MISSING" ]; then
  echo "[차단] 번들에 필수 실행 파일이 없습니다:$MISSING" >&2
  echo "  $DL 에 ollama-windows-amd64.zip · python-3.12.10-embed-amd64.zip · node-v26.13.0-win-x64.zip 을 넣고 다시 실행하세요." >&2
  exit 1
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
for f in agency.py app.py offline_guard.py node_offline_guard.cjs mcp.py hwpx.py docx_out.py regs.py redact.py dismiss.py templates_mgr.py skills.py; do cp "$SRC/server/$f" "$OUT/server/"; done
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
for f in start.ps1 stop.ps1 check.ps1 firewall.ps1; do bom "$SRC/win/$f" "$OUT/$f"; done
cp "$SRC/win/"*.bat "$OUT/"
bom "$SRC/win/README.txt" "$OUT/사용 안내.txt"

# KORDOC_ROOT={HOME} 는 바깥 방어선일 뿐이고, 프로젝트 폴더 밖 경로 차단은 서버(/api/mcp/prepare)가 맡아요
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
  if [ ! -f "$MAN" ]; then
    echo "[차단] 오프라인 풀 번들인데 모델 매니페스트가 없습니다: $MAN" >&2
    echo "  OLLAMA_MODELS=\"$SRC/models\" ollama pull $MODEL_NS:$MODEL_TAG 후 다시 실행하거나, 모델 없이 만들려면 --lite 를 쓰세요." >&2
    exit 1
  fi
  mkdir -p "$OUT/models/manifests/registry.ollama.ai/library/$MODEL_NS" "$OUT/models/blobs"
  cp "$MAN" "$OUT/models/manifests/registry.ollama.ai/library/$MODEL_NS/$MODEL_TAG"
  # 매니페스트에 적힌 크기와 원본·번들 blob 크기를 대조한다(덜 받은 모델·복사 중단 감지)
  python3 -I - "$MAN" "$SRC/models/blobs" "$OUT/models/blobs" <<'PY'
import json, os, shutil, sys
man, src, out = sys.argv[1:4]
m = json.load(open(man, encoding='utf-8'))
for l in [m['config']] + m['layers']:
    b = l['digest'].replace(':', '-')
    s, o = os.path.join(src, b), os.path.join(out, b)
    if not os.path.isfile(s) or os.path.getsize(s) != l['size']:
        sys.stderr.write('[차단] 모델 파일이 없거나 크기가 매니페스트와 다릅니다: %s\n' % s)
        sys.exit(1)
    if not os.path.isfile(o) or os.path.getsize(o) != l['size']:
        shutil.copyfile(s, o)
    if os.path.getsize(o) != l['size']:
        sys.stderr.write('[차단] 모델 파일 복사가 끝나지 않았습니다: %s\n' % o)
        sys.exit(1)
print('  모델 파일 %d개 크기 확인' % (len(m['layers']) + 1))
PY
fi

echo "6/6 압축 파일 만들기(윈도우 한글 파일명 UTF-8 호환)"
caffeinate -i python3 -I - "$OUT" "$OUT.zip" "$LITE" "$MODEL_NS/$MODEL_TAG" <<'PY'
import os, sys, zipfile, unicodedata
src, out, lite, model = sys.argv[1], sys.argv[2], sys.argv[3] == '1', sys.argv[4]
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
        'JoGamDo/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.js',
        'JoGamDo/python/python.exe', 'JoGamDo/node/node.exe', 'JoGamDo/ollama/ollama.exe',
        'JoGamDo/server/node_offline_guard.cjs', 'JoGamDo/firewall.ps1', 'JoGamDo/samples/가상_진술조서.pdf']
if not lite:
    need.append('JoGamDo/models/manifests/registry.ollama.ai/library/' + model)
missing = [n for n in need if n not in names]
sharp = 'JoGamDo/mcp/node_modules/@img/sharp-win32-x64/lib/sharp-win32-x64'
if not any(n.startswith(sharp) and n.endswith('.node') for n in names):
    missing.append(sharp + '*.node')
if missing:
    os.remove(out + '.part')
    sys.stderr.write('[차단] 압축 파일에 필수 파일이 없습니다: %s\n' % ', '.join(missing))
    sys.exit(1)
os.replace(out + '.part', out)
print('압축 파일:', out, round(os.path.getsize(out) / 1e9, 2), 'GB')
PY

echo "산출물 검사 (보고서: $OUT.zip.report.txt)"
CHK_ARGS=(--model "$MODEL_NS:$MODEL_TAG" --check-source)
[ "$LITE" = "1" ] && CHK_ARGS+=(--lite)
if ! python3 -I -B "$SRC/scripts/check_bundle.py" "$OUT.zip" "${CHK_ARGS[@]}"; then
  echo "[차단] 번들 산출물 검사에 실패했습니다. 보고서를 확인하세요: $OUT.zip.report.txt (압축 파일은 그대로 남겨 둡니다)" >&2
  exit 1
fi
