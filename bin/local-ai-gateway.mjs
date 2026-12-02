#!/usr/bin/env node

import http from "node:http";
import https from "node:https";

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);
const MAX_REQUEST_BYTES = 64 * 1024 * 1024;
const DEFAULT_LOCAL_UPSTREAM =
  process.env.LOCAL_AI_LOCAL_UPSTREAM ?? "http://127.0.0.1:18080";
const DEFAULT_ANTHROPIC_UPSTREAM = "https://api.anthropic.com";

function jsonResponse(response, status, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": String(body.length),
  });
  response.end(body);
}

function collectBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    request.on("data", (chunk) => {
      if (settled) {
        return;
      }
      size += chunk.length;
      if (size > MAX_REQUEST_BYTES) {
        settled = true;
        reject(new Error("request body exceeds 64 MiB"));
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (!settled) {
        resolve(Buffer.concat(chunks));
      }
    });
    request.on("error", (error) => {
      if (!settled) {
        reject(error);
      }
    });
  });
}

function forwardedRequestHeaders(request, body, local) {
  const connectionHeaders = new Set(
    (request.headers.connection ?? "")
      .split(",")
      .map((header) => header.trim().toLowerCase())
      .filter(Boolean),
  );
  const headers = {};

  for (const [name, value] of Object.entries(request.headers)) {
    const lowerName = name.toLowerCase();
    if (
      lowerName === "host" ||
      lowerName === "content-length" ||
      lowerName === "cookie" ||
      HOP_BY_HOP_HEADERS.has(lowerName) ||
      connectionHeaders.has(lowerName) ||
      (local && ["authorization", "x-api-key"].includes(lowerName))
    ) {
      continue;
    }
    headers[lowerName] = value;
  }

  headers["content-length"] = String(body.length);
  return headers;
}

function proxyRequest(request, response, upstream, body, local, logError) {
  const parsedRequest = new URL(request.url, "http://local-ai-gateway.invalid");
  const target = new URL(upstream);
  target.pathname = parsedRequest.pathname;
  target.search = parsedRequest.search;
  target.hash = "";
  const transport = target.protocol === "https:" ? https : http;
  const upstreamRequest = transport.request(
    {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || undefined,
      method: request.method,
      path: `${target.pathname}${target.search}`,
      headers: forwardedRequestHeaders(request, body, local),
    },
    (upstreamResponse) => {
      const headers = {};
      for (const [name, value] of Object.entries(upstreamResponse.headers)) {
        if (name && value !== undefined && !HOP_BY_HOP_HEADERS.has(name)) {
          headers[name] = value;
        }
      }
      response.writeHead(upstreamResponse.statusCode ?? 502, headers);
      upstreamResponse.pipe(response);
      upstreamResponse.on("error", (error) => {
        logError(`${local ? "local" : "Anthropic"} upstream response failed: ${error.message}`);
        if (!response.headersSent) {
          jsonResponse(response, 502, {
            type: "error",
            error: { type: "upstream_error", message: "Upstream response failed." },
          });
        } else {
          response.destroy();
        }
      });
    },
  );

  upstreamRequest.on("error", (error) => {
    logError(`${local ? "local" : "Anthropic"} upstream request failed: ${error.message}`);
    if (!response.headersSent) {
      jsonResponse(response, 502, {
        type: "error",
        error: { type: "upstream_error", message: "Upstream request failed." },
      });
    } else {
      response.destroy();
    }
  });
  request.on("aborted", () => upstreamRequest.destroy());
  response.on("close", () => {
    if (!response.writableEnded) {
      upstreamRequest.destroy();
    }
  });
  upstreamRequest.end(body);
}

export function createGatewayServer({
  localUpstream = DEFAULT_LOCAL_UPSTREAM,
  anthropicUpstream = DEFAULT_ANTHROPIC_UPSTREAM,
  modelAlias = "qwen3-coder",
  logError = (message) => console.error(message),
} = {}) {
  return http.createServer(async (request, response) => {
    if (!request.url?.startsWith("/")) {
      jsonResponse(response, 400, {
        type: "error",
        error: { type: "invalid_request_error", message: "Expected an origin-form request path." },
      });
      return;
    }

    const parsedRequest = new URL(request.url, "http://local-ai-gateway.invalid");
    if (parsedRequest.origin !== "http://local-ai-gateway.invalid") {
      jsonResponse(response, 400, {
        type: "error",
        error: { type: "invalid_request_error", message: "Expected a local gateway path." },
      });
      return;
    }

    const path = parsedRequest.pathname;
    if (
      (path === "/health" && request.method === "GET") ||
      (path === "/v1/models" && request.method === "GET")
    ) {
      proxyRequest(request, response, localUpstream, Buffer.alloc(0), true, logError);
      return;
    }

    if (!path.startsWith("/v1/")) {
      jsonResponse(response, 404, {
        type: "error",
        error: { type: "not_found_error", message: "Unknown gateway endpoint." },
      });
      return;
    }

    if (request.method !== "POST") {
      jsonResponse(response, 405, {
        type: "error",
        error: { type: "invalid_request_error", message: "Only POST is supported for this endpoint." },
      });
      return;
    }

    if (request.headers["content-encoding"] && request.headers["content-encoding"] !== "identity") {
      request.resume();
      jsonResponse(response, 415, {
        type: "error",
        error: { type: "invalid_request_error", message: "Compressed request bodies are not supported." },
      });
      return;
    }

    let body;
    try {
      const contentLength = Number(request.headers["content-length"] ?? 0);
      if (contentLength > MAX_REQUEST_BYTES) {
        request.resume();
        jsonResponse(response, 413, {
          type: "error",
          error: { type: "invalid_request_error", message: "Request body exceeds 64 MiB." },
        });
        return;
      }
      body = await collectBody(request);
    } catch (error) {
      if (!response.destroyed) {
        const tooLarge = error.message.includes("exceeds 64 MiB");
        jsonResponse(response, tooLarge ? 413 : 400, {
          type: "error",
          error: {
            type: "invalid_request_error",
            message: tooLarge ? "Request body exceeds 64 MiB." : "Could not read request body.",
          },
        });
      }
      return;
    }

    let payload;
    try {
      payload = JSON.parse(body.toString("utf8"));
    } catch {
      jsonResponse(response, 400, {
        type: "error",
        error: { type: "invalid_request_error", message: "Request body must be valid JSON." },
      });
      return;
    }

    if (typeof payload.model !== "string" || payload.model.length === 0) {
      jsonResponse(response, 400, {
        type: "error",
        error: { type: "invalid_request_error", message: "A model ID is required." },
      });
      return;
    }

    const local = payload.model === modelAlias;
    if (
      !local &&
      !request.headers.authorization &&
      !request.headers["x-api-key"]
    ) {
      jsonResponse(response, 401, {
        type: "error",
        error: {
          type: "authentication_error",
          message: "Sign in to Claude in this profile to use hosted models.",
        },
      });
      return;
    }

    proxyRequest(
      request,
      response,
      local ? localUpstream : anthropicUpstream,
      body,
      local,
      logError,
    );
  });
}
