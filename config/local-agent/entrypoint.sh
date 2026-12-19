#!/usr/bin/env bash
set -euo pipefail

exec llama-server \
  --model "${LOCAL_AGENT_MODEL:-/models/Qwen3-8B-Q4_K_M.gguf}" \
  --host 127.0.0.1 --port 8080 \
  --ctx-size 8192 --n-predict 2048 \
  --threads 6 --parallel 1 \
  --jinja --no-webui \
  --n-gpu-layers "${LOCAL_AGENT_GPU_LAYERS:-99}"
