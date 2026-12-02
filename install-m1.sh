#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
command -v brew >/dev/null || { echo 'Install Homebrew first: https://brew.sh'; exit 1; }
xcode-select -p >/dev/null || { xcode-select --install; exit 1; }
brew install cmake
mkdir -p "$HOME/.local-ai"
cd "$HOME/.local-ai"
[[ -d llama.cpp/.git ]] || git clone https://github.com/ggml-org/llama.cpp.git
cd llama.cpp
cmake -B build -DCMAKE_BUILD_TYPE=Release -DGGML_RPC=ON -DGGML_METAL=ON
cmake --build build -j 4 --config Release
git rev-parse HEAD | tee "$HOME/.local-ai/revision"
echo 'Copy the hash above into install-worker.sh command on ThinkPad.'
