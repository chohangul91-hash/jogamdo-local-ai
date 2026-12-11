#!/bin/zsh
# 외장 SSD의 Ollama 서버 실행 (모델도 SSD에 저장)
BASE="$(cd "$(dirname "$0")" && pwd)"
export OLLAMA_MODELS="$BASE/models"
export OLLAMA_CONTEXT_LENGTH=40960
export OLLAMA_FLASH_ATTENTION=1
export OLLAMA_KV_CACHE_TYPE=q8_0
exec "$BASE/ollama/ollama" serve
