#!/usr/bin/env node
import { createVerificationServer } from "./src/api.js";

const port = Number(process.env.PORT ?? "8787");
const host = process.env.HOST ?? "127.0.0.1";

const server = createVerificationServer({
  rpcUrl: process.env.POLYGON_RPC_URL ?? null,
  udApiKey: process.env.UD_API_KEY ?? null,
});

server.listen(port, host, () => {
  process.stdout.write(`AI4 domain verifier listening on http://${host}:${port}\n`);
});
