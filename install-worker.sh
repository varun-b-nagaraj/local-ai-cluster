#!/usr/bin/env bash
set -euo pipefail
REV=${1:?Supply M1 git revision}
sudo apt update
sudo apt install -y git cmake build-essential libcurl4-openssl-dev
mkdir -p "$HOME/.local-ai"
cd "$HOME/.local-ai"
[[ -d llama.cpp/.git ]] || git clone https://github.com/ggml-org/llama.cpp.git
cd llama.cpp
git fetch origin
git checkout --detach "$REV"
cmake -B build -DCMAKE_BUILD_TYPE=Release -DGGML_RPC=ON -DGGML_NATIVE=ON
cmake --build build --config Release -j 6
