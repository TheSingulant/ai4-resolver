import { Resolver } from "node:dns/promises";

function isCancelled(result: PromiseSettledResult<unknown>): boolean {
  if (result.status !== "rejected") return false;
  const code = (result.reason as { code?: string } | null)?.code;
  return code === "ECANCELLED";
}

/**
 * One manifest hostname resolution. A records are listed before AAAA records.
 * The caller still keeps the first address that passes the existing IP policy.
 * `servers` is for tests that point at a resolver which does not answer.
 */
export async function lookupManifestHost(
  hostname: string,
  signal?: AbortSignal,
  servers?: readonly string[],
): Promise<Array<{ address: string; family: number }>> {
  if (signal?.aborted) throw new Error("manifest_timeout");
  const resolver = new Resolver();
  if (servers && servers.length > 0) resolver.setServers([...servers]);
  const onAbort = () => {
    try {
      resolver.cancel();
    } catch {
      // Abort listeners must not throw.
    }
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const [v4, v6] = await Promise.allSettled([resolver.resolve4(hostname), resolver.resolve6(hostname)]);
    if (signal?.aborted || isCancelled(v4) || isCancelled(v6)) throw new Error("manifest_timeout");
    const records: Array<{ address: string; family: number }> = [];
    if (v4.status === "fulfilled") {
      for (const address of v4.value) records.push({ address, family: 4 });
    }
    if (v6.status === "fulfilled") {
      for (const address of v6.value) records.push({ address, family: 6 });
    }
    if (records.length === 0) throw new Error("manifest_host_rejected");
    return records;
  } finally {
    try {
      signal?.removeEventListener("abort", onAbort);
    } catch {
      // Listener cleanup must not escape.
    }
    try {
      resolver.cancel();
    } catch {
      // Resolver cleanup must not escape.
    }
  }
}
