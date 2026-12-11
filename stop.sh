#!/bin/zsh
# 조감도(JoGamDo) 웹서버·AI 엔진·도구 프로세스를 모두 안전하게 끈다
BASE="$(cd "$(dirname "$0")" && pwd)"
# pkill·pgrep -f 는 확장 정규식이라 경로의 ( ) [ ] + . 등을 이스케이프해야 일치한다
QBASE="$(printf '%s' "$BASE" | sed -e 's/[][\\.*^$(){}?+|]/\\&/g')"

stop_all() {
  sig="$1"
  for pat in \
    "$QBASE/server/app.py" \
    "$QBASE/ollama/" \
    "$QBASE/llama/" \
    "$QBASE/node/" \
    "$QBASE/officecli/" \
    "LocalLLM/server/app.py" \
    "LocalLLM/ollama/" \
    "LocalLLM/llama/" \
    "LocalLLM/node/" \
    "LocalLLM/officecli/"; do
    pkill "$sig" -f "$pat" 2>/dev/null || true
  done
}

any_running() {
  for pat in \
    "$QBASE/server/app.py" \
    "$QBASE/ollama/" \
    "$QBASE/llama/" \
    "$QBASE/node/" \
    "$QBASE/officecli/" \
    "LocalLLM/server/app.py" \
    "LocalLLM/ollama/" \
    "LocalLLM/llama/" \
    "LocalLLM/node/" \
    "LocalLLM/officecli/"; do
    if pgrep -f "$pat" >/dev/null 2>&1; then
      return 0
    fi
  done
  return 1
}

# 먼저 정상 종료(TERM)를 보내 열어 둔 기록·모델 파일을 안전하게 닫게 한다
stop_all -TERM

# 외장 SSD 를 바로 뺄 수 있도록 최대 2초까지 종료 완료를 기다린다
for _ in 1 2 3 4; do
  any_running || exit 0
  sleep 0.5
done

# 응답 없이 남아 있는 프로세스가 있으면 강제 종료(KILL)로 정리한다
stop_all -KILL
exit 0
