#!/usr/bin/env bash
set -euo pipefail
exec ssh -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -N -L 127.0.0.1:18080:127.0.0.1:8080 "${1:?Supply M1 username@100.66.98.28}"
