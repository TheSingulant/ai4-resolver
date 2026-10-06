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

function shutdownLine(event: string, version: string, message?: string): string {
  const line: Record<string, string> = {
    timestamp: new Date().toISOString(),
    event,
    version,
  };
  if (message) line.message = message.slice(0, 300);
  return `${JSON.stringify(line)}\n`;
}

/** Register SIGTERM and SIGINT. The first signal drains. A second signal exits immediately. */
export function installGracefulShutdown(server: VerificationServer, options: ShutdownOptions): () => void {
  const target = options.target ?? process;
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const version = options.version ?? "unknown";
  let started = false;
  let forced = false;
  const onSignal = () => {
    if (started) {
      if (forced) return;
      forced = true;
      process.stderr.write(shutdownLine("shutdown_forced", version));
      exit(1);
      return;
    }
    started = true;
    process.stdout.write(shutdownLine("draining", version));
    void gracefulStop(server, options.graceMs).then(
      () => {
        if (!forced) exit(0);
      },
      (error: unknown) => {
        if (forced) return;
        const message = error instanceof Error ? error.message : "shutdown failed";
        process.stderr.write(shutdownLine("shutdown_error", version, message));
        exit(1);
      },
    );
  };
  target.on("SIGTERM", onSignal);
  target.on("SIGINT", onSignal);
  return onSignal;
}
