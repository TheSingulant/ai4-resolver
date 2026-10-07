#!/usr/bin/env node
import { createVerificationServer } from "./src/api.js";
import { loadVerifierConfig } from "./src/runtime-config.js";
import { installGracefulShutdown } from "./src/shutdown.js";

const loaded = loadVerifierConfig(process.env);

if (!loaded.bindable) {
  process.stderr.write(`ai4-verifier config invalid: ${loaded.errors.join(", ")}\n`);
  process.exit(1);
}

if (!loaded.ok) {
  process.stderr.write(`ai4-verifier config invalid: ${loaded.errors.join(", ")}\n`);
}

const server = createVerificationServer(
  {
    rpcUrl: loaded.rpcUrl,
    udApiKey: loaded.udApiKey,
  },
  loaded.runtime,
);

installGracefulShutdown(server, {
  graceMs: loaded.runtime.maxVerifyMs,
  version: loaded.runtime.versionHeader,
});

server.listen(loaded.port, loaded.host, () => {
  const line = {
    timestamp: new Date().toISOString(),
    event: "listen",
    host: loaded.host,
    port: loaded.port,
    version: loaded.runtime.versionHeader,
  };
  process.stdout.write(`${JSON.stringify(line)}\n`);
});
