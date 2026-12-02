#!/usr/bin/env bash
set -euo pipefail
cd "$HOME/.local-ai/llama.cpp"
# Loopback only; SSH tunnel from M1 carries RPC.
exec ./build/bin/ggml-rpc-server -H 127.0.0.1 -p 50052 -t 6 -c
