#!/bin/zsh
# 실행 파일이 스크립트인 앱(조감도.app)은 애플 칩 맥에서도 인텔용(Rosetta)으로 뜬다. 그대로 켜면 엔진도 인텔용으로 떠서
# GPU 를 찾지 못하고 CPU 로만 돌아 수십 배 느려진다(2026-12-22 확인). 그래서 애플 칩용으로 다시 연다
if [ "$(/usr/sbin/sysctl -n sysctl.proc_translated 2>/dev/null)" = 1 ]; then
  exec /usr/bin/arch -arm64 /bin/zsh "$0" "$@"
fi
setopt null_glob
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
# Ollama 서버와 조감도 웹서버를 (꺼져 있으면) 함께 켠다
BASE="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$BASE/logs"
# 내려받은 압축본에서 꺼낸 보조 바이너리는 격리 속성 때문에 실행 즉시 종료(-9)되므로 먼저 풀어 둔다
for b in imgocr pdftext pdfredact; do
  if [ -f "$BASE/server/$b" ]; then
    chmod +x "$BASE/server/$b"
    xattr -d com.apple.quarantine "$BASE/server/$b" 2>/dev/null || true
  fi
done
export LOCAL_AI_PORT="${LOCAL_AI_PORT:-11450}"
export OLLAMA_CONTEXT_LENGTH="${OLLAMA_CONTEXT_LENGTH:-40960}"
export LOCAL_AI_ENGINE="${LOCAL_AI_ENGINE:-ollama}"
# Ollama 는 켜질 때 스스로 ollama.com 에 접속한다(추천 모델·클라우드 목록). 바깥 통신을 하지 않도록 끈다. 모델 받기(pull)는 그대로 된다.
export OLLAMA_NO_CLOUD=1

OLLAMA_BIN="${LOCAL_AI_OLLAMA_BIN:-}"
if [ -z "$OLLAMA_BIN" ] || [ ! -x "$OLLAMA_BIN" ]; then
  for cand in \
    "$BASE/ollama/ollama" \
    "$HOME/LocalLLM/ollama/ollama" \
    /Volumes/*/LocalLLM/ollama/ollama \
    /Volumes/*/ollama/ollama \
    /Volumes/*/*/ollama/ollama \
    "$(command -v ollama 2>/dev/null)" \
    /opt/homebrew/bin/ollama \
    /usr/local/bin/ollama \
    /Applications/Ollama.app/Contents/Resources/ollama; do
    if [ -n "$cand" ] && [ -x "$cand" ]; then
      OLLAMA_BIN="$cand"
      break
    fi
  done
fi

MODELS_DIR="${LOCAL_AI_MODELS_DIR:-}"
if [ -z "$MODELS_DIR" ]; then
  if [ -d "$BASE/models" ]; then
    MODELS_DIR="$BASE/models"
  elif [ -n "$OLLAMA_BIN" ]; then
    PARENT="$(dirname "$(dirname "$OLLAMA_BIN")")"
    [ -d "$PARENT/models" ] && MODELS_DIR="$PARENT/models"
  fi
fi

# 1) Ollama 가 꺼져 있으면 먼저 켠다
if ! curl -s -m 3 http://127.0.0.1:11434/api/version >/dev/null; then
  pkill -f "ollama serve" 2>/dev/null && sleep 1 || true
  pkill -9 -f "ollama serve" 2>/dev/null || true
  if [ -n "$OLLAMA_BIN" ] && [ -x "$OLLAMA_BIN" ]; then
    if [ -n "$MODELS_DIR" ]; then
      OLLAMA_MODELS="$MODELS_DIR" OLLAMA_CONTEXT_LENGTH="$OLLAMA_CONTEXT_LENGTH" OLLAMA_FLASH_ATTENTION=1 OLLAMA_KV_CACHE_TYPE=q8_0 OLLAMA_KEEP_ALIVE=-1 nohup "$OLLAMA_BIN" serve >> "$BASE/logs/ollama.log" 2>&1 &
    else
      OLLAMA_CONTEXT_LENGTH="$OLLAMA_CONTEXT_LENGTH" OLLAMA_FLASH_ATTENTION=1 OLLAMA_KV_CACHE_TYPE=q8_0 OLLAMA_KEEP_ALIVE=-1 nohup "$OLLAMA_BIN" serve >> "$BASE/logs/ollama.log" 2>&1 &
    fi
    for i in {1..20}; do
      curl -s -m 1 http://127.0.0.1:11434/api/version >/dev/null && break
      sleep 0.5
    done
  else
    echo "[조감도] ollama 실행 파일을 찾지 못했습니다. 외장 SSD 연결 또는 ollama 설치를 확인하세요." >> "$BASE/logs/ollama.log"
  fi
fi

# 2) 웹서버가 꺼져 있으면 켠다
if ! curl -s -m 2 http://127.0.0.1:$LOCAL_AI_PORT/ >/dev/null; then
  nohup /usr/bin/python3 -I "$BASE/server/app.py" > "$BASE/logs/web.log" 2>&1 &
fi

for i in {1..30}; do
  curl -s -m 1 http://127.0.0.1:11434/api/version >/dev/null && curl -s -m 1 http://127.0.0.1:$LOCAL_AI_PORT/ >/dev/null && exit 0
  sleep 0.5
done
exit 1
