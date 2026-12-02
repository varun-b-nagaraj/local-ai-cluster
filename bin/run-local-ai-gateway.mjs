#!/usr/bin/env node

import { createGatewayServer } from "./local-ai-gateway.mjs";

const port = Number(process.env.LOCAL_AI_GATEWAY_PORT ?? 18082);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("LOCAL_AI_GATEWAY_PORT must be a valid TCP port.");
}

const server = createGatewayServer();
server.on("error", (error) => {
  console.error(`Local AI model gateway listener failed: ${error.message}`);
  process.exitCode = 1;
});
console.log(`Starting local AI model gateway on 127.0.0.1:${port}`);
server.listen(port, "127.0.0.1", () => {
  console.log(`Local AI model gateway listening on 127.0.0.1:${port}`);
});
