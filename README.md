# Local AI cluster

This cluster runs Qwen3-Coder across the M1 MacBook Air and the Lenovo WSL2 host. The M4 is only a client and controller. Its network can change or disconnect without unloading the model.

## Architecture

```text
VS Code / Claude Code on M4
  -> 127.0.0.1:18082
  -> local model-aware gateway
      -> qwen3-coder -> 127.0.0.1:18080 -> SSH tunnel -> M1 llama-server
      -> Claude model -> api.anthropic.com
  -> Metal on the M1
  -> supervised direct M1-to-ThinkPad SSH tunnel
  -> ThinkPad RPC CPU worker on 127.0.0.1:50052
```

Raw RPC and inference listeners stay on loopback. No Docker, Ollama, public listener, or Vercel proxy is involved. Tailscale plus SSH works from any network the M4 joins. Vercel cannot reach private Tailscale addresses and is unnecessary when the M4 is the only client.

## Model and memory

- Model: `Qwen3-Coder-30B-A3B-Instruct-Q4_K_M.gguf`
- Alias: `qwen3-coder`
- Backend: llama.cpp RPC at revision `ce94c097bc2e6d8023728ce9f85de8247264d8b7`
- Context: 131,072 tokens
- Split: 50% M1 Metal, 50% ThinkPad CPU
- KV cache: Q4_0 keys and values with Flash Attention
- Batch: 256; microbatch: 64; one parallel slot

The actual GGUF reports 48 layers, 4 KV heads, 128 key/value dimensions, and a native 262,144-token context. At 128K, Q4_0 KV uses about 3.375 GiB total:

```text
48 layers * 4 KV heads * 128 dimensions * K/V * 131072 tokens * 18/32 bytes
```

At 256K the KV cache alone would be about 6.75 GiB. That leaves too little physical-memory headroom alongside the 17 GiB model and operating systems, so 128K is the practical target pending the final stress test. Q4_K_M was retained because lower quants lose coding quality and larger quants consume the memory reserved for long context. Newer dense 27B Qwen models would compute all parameters per token; this coding-specific MoE activates about 3.3B and is the practical choice on these machines.

## Commands

The controller is installed at `~/.local/bin/local-ai`:

```bash
local-ai start
local-ai stop
local-ai restart
local-ai status
local-ai toggle
local-ai logs
local-ai doctor
```

`start` is idempotent and does not reload a healthy or still-loading model. When the M1 inference process and its direct RPC tunnel are already running, it preserves them and only ensures the M4 API tunnel is available. From a stopped state, it checks both workers, verifies matching llama.cpp revisions, starts the RPC worker, validates the direct M1-to-ThinkPad path, starts inference, and waits for readiness. Worker port probes have bounded timeouts.

`stop` disables and stops the inference server, both dedicated tunnels, and the RPC worker. Disabled service state persists across reboots, so compute remains free for training until the next explicit start. An unreachable worker is reported as unknown, never assumed stopped.

## Services

M1 launchd labels:

- `com.varun.local-ai.rpc-tunnel`
- `com.varun.local-ai.inference`

ThinkPad user service:

- `local-ai-rpc.service`

M4 launchd label:

- `com.varun.local-ai.api-tunnel`

The ThinkPad RPC service uses `-c` and stores persistent weight tensors under `~/.local-ai/cache/qwen3-coder/rpc`. This avoids retransmitting roughly 8 GiB on later model loads. Prompt KV stays in RAM; a persistent 3.4 GiB slot file was not enabled because the M1 has only about 18 GiB free.

WSL2 must be awake for the ThinkPad service to exist. A systemd user unit cannot start Windows or WSL after the PC shuts down or sleeps. Once WSL and Tailscale are available, `local-ai start` enables the unit and starts it without a terminal.

## One-click launchers

`Local AI Cluster.app` and `Local AI Status.app` are installed in `~/Applications` and on the Desktop. They appear in Spotlight and can be dragged to the Dock. The toggle launcher backgrounds long model loading and reports progress through notifications.

No native Shortcuts entry was created: macOS's `shortcuts` CLI can list, view, run, and sign shortcuts but cannot create one, and safe UI automation could not dispatch the creation action. Use `Local AI Cluster.app` from Desktop, Applications, Spotlight, or the Dock as the one-click toggle.

## VS Code

The existing `Local AI` profile uses the graphical Claude Code panel and `http://127.0.0.1:18082`. A model-aware local gateway routes the `qwen3-coder` custom model to the cluster. The underlying cluster SSH tunnel remains on `127.0.0.1:18080`.

The profile sets `CLAUDE_CONFIG_DIR=~/.claude-local-ai`, disables account MCP servers and plugins, turns off screenshot/open-file auto-attachment, and disables thinking and prompt suggestions. It uses a `local-only` placeholder API key because compact mode does not read Claude OAuth credentials. The gateway strips this placeholder before sending requests to the M1. Use the Default VS Code profile for hosted Claude models.

The local wrapper keeps the full Claude Code coding instructions but exposes only the core Bash, Edit, and Read tools. It also explicitly tells Qwen to use those tools instead of claiming it cannot access the computer. A measured fresh request fell from 78.6 KB and 19,645 input tokens to 17.2 KB and 4,306 input tokens. The Local AI profile includes `~/Downloads` in its file permission scope. Full Claude Code mode is still available in the Default profile, but its 17–20K-token initial requests take several minutes on the ThinkPad CPU worker. `CLAUDE_CODE_MAX_CONTEXT_TOKENS=131072` makes compaction use the real server window for the custom alias.

The Default VS Code profile and `~/.claude/settings.json` are unchanged. They continue to use hosted Claude normally.

Qwen3-Coder is text-only. Do not attach screenshots in the Local AI profile.

## Logs and recovery

Use `local-ai logs` for only cluster-specific logs. Primary files are:

- M4: `~/.local-ai/logs/api-tunnel.err.log`
- M1: `~/.local-ai/logs/inference.log`, `inference.err.log`, and `rpc-tunnel.err.log`
- ThinkPad: `journalctl --user -u local-ai-rpc.service`

After an M4 network change, launchd reconnects the API tunnel. The model remains loaded because worker communication is independent of the M4. After a worker restart, run `local-ai start`; enabled services recover automatically unless the cluster was intentionally stopped.

`local-ai doctor` checks SSH, model presence, revisions, service files, the VS Code endpoint, and API health. It distinguishes unreachable from stopped.

## Verification and benchmarks

Run after both workers are online:

```bash
scripts/test-api
scripts/test-claude-agent
scripts/benchmark-api
scripts/benchmark-api --long
```

The first server load with `-c 131072` completed in about 41m40s while Tailscale connectivity was being restored and the RPC cache was filled to about 7.6 GiB. This was not a clean warm-start benchmark.

`scripts/test-api` passed health/model alias, Anthropic messages, streaming, tool call/result, and cancellation checks. The isolated Claude Code task read and edited a JavaScript file, and its test printed `AGENT_TEST_OK`. The request grew to about 20K tokens; the uncached prefill reached 13.8 tokens/s at 16K tokens, while a cached follow-up measured 3.4 prompt tokens/s and 2.5 generation tokens/s. The CLI emitted `unrecognized_model` events and did not exit cleanly, so this is not a clean end-to-end harness pass or a test of the graphical VS Code panel.

During that long request the ThinkPad RPC service used about 11 GiB of 13 GiB RAM (11.1 GiB peak) and 288 MiB of 16 GiB swap; M1 swap use was about 3.0–3.4 GiB of 4 GiB. The server loaded with 128K configured and served the 20K-token task, but a prompt near the full 128K window was not tested. The `--long` benchmark remains intentionally unrun because long-context prefill is slow and memory headroom is limited. The previous 4K baseline was about 13.96 prompt tokens/s, 6.83 generation tokens/s, and six minutes for cold startup.

## Updating safely

Stop the cluster first. Keep both llama.cpp checkouts on the same commit, rebuild RPC support on both, and verify `llama-server --version` and `ggml-rpc-server --version` before starting. Never update only one worker. Put a replacement model on the M1, keep the old model until tests pass, then update `config/cluster.env` and `remote/m1/local-ai-inference`. Avoid redundant model downloads; the ThinkPad cache contains tensors, not a standalone GGUF.
