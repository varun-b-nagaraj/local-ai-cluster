#!/usr/bin/env bash
set -euo pipefail
WORKER=${1:?Supply Windows SSH username or WSL SSH username at ThinkPad address}
CTX=${CTX:-65536}
cd "$HOME/.local-ai/llama.cpp"
# SSH server must reach WSL loopback, preferably directly in WSL.
ssh -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -N -L 127.0.0.1:50053:127.0.0.1:50052 "$WORKER" &
TUNNEL=$!
trap 'kill "$TUNNEL" 2>/dev/null || true' EXIT
sleep 3
kill -0 "$TUNNEL"
./build/bin/llama-server --rpc 127.0.0.1:50053 --list-devices
./build/bin/llama-server -hf ggml-org/Qwen3-Coder-30B-A3B-Instruct-GGUF:Q4_K_M --alias local-coder --rpc 127.0.0.1:50053 --host 127.0.0.1 --port 8080 --jinja -ngl all -sm layer -np 1 -c "$CTX" -b 256 -ub 64 -fa on -ctk q8_0 -ctv q8_0 --no-webui
