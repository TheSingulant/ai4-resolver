import type { VerificationServer } from "./api.js";

export interface ShutdownOptions {
  graceMs: number;
  version?: string;
  exit?: (code: number) => void;
  target?: { on(signal: string, listener: () => void): void };
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function gracefulStop(server: VerificationServer, graceMs: number): Promise<void> {
  server.drain();
  const deadline = Date.now() + Math.max(0, graceMs);
  while (server.activeVerifications() > 0 && Date.now() < deadline) {
    await wait(25);
  }
  if (server.activeVerifications() > 0) server.closeAllConnections();
  else server.closeIdleConnections();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error && (error as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING") reject(error);
      else resolve();
    });
  });
}

/** Register SIGTERM and SIGINT. A second signal does not start a second stop. */
export function installGracefulShutdown(server: VerificationServer, options: ShutdownOptions): () => void {
  const target = options.target ?? process;
  const exit = options.exit ?? ((code: number) => process.exit(code));
  let started = false;
  const onSignal = () => {
    if (started) return;
    started = true;
    const line = {
      timestamp: new Date().toISOString(),
      event: "draining",
      version: options.version ?? "unknown",
    };
    process.stdout.write(`${JSON.stringify(line)}\n`);
    void gracefulStop(server, options.graceMs).then(
      () => exit(0),
      () => exit(0),
    );
  };
  target.on("SIGTERM", onSignal);
  target.on("SIGINT", onSignal);
  return onSignal;
}
