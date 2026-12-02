#!/usr/bin/env python3
"""Capture Claude Code request size without sending data to a model."""

import json
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer


class Handler(BaseHTTPRequestHandler):
    captured = False

    def log_message(self, *_):
        pass

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length)
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError:
            payload = {}

        if self.path.endswith("/count_tokens"):
            self.send_json({"input_tokens": max(1, length // 4)})
            return

        if not Handler.captured:
            system = payload.get("system", "")
            if isinstance(system, list):
                system = "".join(str(block.get("text", "")) for block in system if isinstance(block, dict))
            messages = json.dumps(payload.get("messages", []), separators=(",", ":"))
            summary = {
                "request_bytes": length,
                "rough_token_upper_bound": length // 3,
                "system_characters": len(system),
                "tool_count": len(payload.get("tools", [])),
                "tool_names": [tool.get("name", "") for tool in payload.get("tools", []) if isinstance(tool, dict)],
                "tool_schema_bytes": len(json.dumps(payload.get("tools", []), separators=(",", ":"))),
                "message_bytes": len(messages),
                "model": payload.get("model"),
                "stream": payload.get("stream"),
            }
            print(json.dumps(summary), flush=True)
            Handler.captured = True

        if payload.get("stream"):
            events = [
                ("message_start", {"type": "message_start", "message": {"id": "msg_capture", "type": "message", "role": "assistant", "model": "qwen3-coder", "content": [], "stop_reason": None, "stop_sequence": None, "usage": {"input_tokens": max(1, length // 4), "output_tokens": 0}}}),
                ("content_block_start", {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}),
                ("content_block_delta", {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "CAPTURE_OK"}}),
                ("content_block_stop", {"type": "content_block_stop", "index": 0}),
                ("message_delta", {"type": "message_delta", "delta": {"stop_reason": "end_turn", "stop_sequence": None}, "usage": {"output_tokens": 1}}),
                ("message_stop", {"type": "message_stop"}),
            ]
            body = "".join(f"event: {name}\ndata: {json.dumps(data)}\n\n" for name, data in events).encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        else:
            self.send_json({
                "id": "msg_capture", "type": "message", "role": "assistant", "model": "qwen3-coder",
                "content": [{"type": "text", "text": "CAPTURE_OK"}], "stop_reason": "end_turn",
                "stop_sequence": None, "usage": {"input_tokens": max(1, length // 4), "output_tokens": 1},
            })

    def send_json(self, payload):
        body = json.dumps(payload).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


HTTPServer(("127.0.0.1", int(sys.argv[1]) if len(sys.argv) > 1 else 18082), Handler).serve_forever()

