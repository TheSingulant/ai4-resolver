/**
 * Loopback entry for the local Verify page.
 * Run with: npx vite-node verify/serve.ts
 */

import { createVerifyServer } from "./server.js";

const port = Number(process.env.PORT ?? "8790");
const host = "127.0.0.1";
const verifier = process.env.AI4_VERIFIER_URL?.trim();

createVerifyServer().listen(port, host, () => {
  const via = verifier ? ` proxying verifier ${verifier}` : " with no AI4_VERIFIER_URL";
  process.stdout.write(`AI4 Verify UI on http://${host}:${port}/verify/${via}\n`);
});
