import assert from "node:assert/strict";
import http from "node:http";
import { after, test } from "node:test";
import { createGatewayServer } from "../bin/local-ai-gateway.mjs";

const localRequests = [];
const hostedRequests = [];

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve(`http://127.0.0.1:${server.address().port}`);
    });
  });
}

function bodyOf(request) {
  return new Promise((resolve) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

const localServer = http.createServer(async (request, response) => {
  const body = await bodyOf(request);
  localRequests.push({ method: request.method, url: request.url, headers: request.headers, body });
  if (request.url === "/health") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end('{"status":"ok"}');
  } else if (request.url === "/v1/models") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end('{"data":[{"id":"qwen3-coder"}]}');
  } else {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ routed: "local", request: JSON.parse(body) }));
  }
});

const hostedServer = http.createServer(async (request, response) => {
  const body = await bodyOf(request);
  hostedRequests.push({ method: request.method, url: request.url, headers: request.headers, body });
  const payload = JSON.parse(body);
  if (payload.stream) {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write("event: message_start\n\n");
    response.end("event: message_stop\n\n");
  } else {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ routed: "hosted", request: payload }));
  }
});

const localUpstream = await listen(localServer);
const anthropicUpstream = await listen(hostedServer);
const gateway = createGatewayServer({
  localUpstream,
  anthropicUpstream,
  logError: () => {},
});
const gatewayUrl = await listen(gateway);

after(async () => {
  for (const server of [gateway, localServer, hostedServer]) {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("health and model listing use the local cluster", async () => {
  const health = await fetch(`${gatewayUrl}/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok" });

  const models = await fetch(`${gatewayUrl}/v1/models`);
  assert.equal(models.status, 200);
  assert.deepEqual((await models.json()).data, [{ id: "qwen3-coder" }]);
});

test("Qwen requests route locally without forwarding credentials", async () => {
  const response = await fetch(`${gatewayUrl}/v1/messages`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer do-not-forward",
      "x-api-key": "do-not-forward",
    },
    body: JSON.stringify({ model: "qwen3-coder", messages: [] }),
  });

  assert.equal(response.status, 200);
  assert.equal((await response.json()).routed, "local");
  const request = localRequests.at(-1);
  assert.equal(request.headers.authorization, undefined);
  assert.equal(request.headers["x-api-key"], undefined);
  assert.equal(hostedRequests.length, 0);
});

test("hosted models route to Anthropic with OAuth headers and stream intact", async () => {
  const response = await fetch(`${gatewayUrl}/v1/messages?beta=true`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer hosted-session-token",
      "anthropic-beta": "oauth-2025-04-20",
    },
    body: JSON.stringify({ model: "claude-sonnet-4-5", stream: true }),
  });

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/event-stream");
  assert.match(await response.text(), /message_stop/);
  const request = hostedRequests.at(-1);
  assert.equal(request.url, "/v1/messages?beta=true");
  assert.equal(request.headers.authorization, "Bearer hosted-session-token");
  assert.equal(request.headers["anthropic-beta"], "oauth-2025-04-20");
  assert.equal(localRequests.filter((entry) => entry.url.startsWith("/v1/messages")).length, 1);
});

test("hosted requests without credentials fail explicitly", async () => {
  const hostedCount = hostedRequests.length;
  const response = await fetch(`${gatewayUrl}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "claude-opus-4-5" }),
  });

  assert.equal(response.status, 401);
  assert.match((await response.json()).error.message, /Sign in to Claude/);
  assert.equal(hostedRequests.length, hostedCount);
});

test("absolute-form proxy requests are rejected", async () => {
  const response = await fetch(`${gatewayUrl}//127.0.0.1:1/v1/messages`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer not-forwarded",
    },
    body: JSON.stringify({ model: "claude-sonnet-4-5" }),
  });

  assert.equal(response.status, 400);
});
