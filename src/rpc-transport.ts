import http from "node:http";
import https from "node:https";
import { gunzipSync } from "node:zlib";
import { FetchRequest, JsonRpcProvider, type FetchCancelSignal, type FetchGetUrlFunc } from "ethers";

/**
 * JSON-RPC status codes this transport refuses to hand back to ethers.
 * 3xx: never follow or return a redirect. 429: never let ethers sleep and retry,
 * because that backoff could outlive the verification budget while the
 * concurrency slot is still counted. Both fail closed as transport errors.
 */
export function rejectedRpcStatus(statusCode: number): string | null {
  if (statusCode >= 300 && statusCode < 400) return "rpc_redirect_rejected";
  if (statusCode === 429) return "rpc_rate_limited";
  return null;
}

function cancelled(): Error {
  const error = new Error("request cancelled");
  (error as NodeJS.ErrnoException).code = "CANCELLED";
  return error;
}

/**
 * HTTP transport for the FetchRequest that JsonRpcProvider actually sends.
 * The provider clones the request, so cancel() on the original object is not used.
 * Parent abort destroys the live socket outside the AbortSignal listener's throw path.
 */
export function createAbortableGetUrl(parent?: AbortSignal): FetchGetUrlFunc {
  return async (req, ethersSignal?: FetchCancelSignal) => {
    if (ethersSignal?.cancelled || parent?.aborted) throw cancelled();
    const protocol = req.url.split(":")[0]?.toLowerCase();
    if (protocol !== "http" && protocol !== "https") throw new Error("unsupported protocol");
    const requestFn = protocol === "http" ? http.request : https.request;
    const request = requestFn(req.url, {
      method: req.method,
      headers: req.headers,
    });
    if (req.timeout > 0) {
      request.setTimeout(req.timeout, () => {
        try {
          request.destroy();
        } catch {
          // Socket cleanup must not escape the timeout handler.
        }
      });
    }
    return await new Promise((resolve, reject) => {
      let settled = false;
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        try {
          parent?.removeEventListener("abort", onParent);
        } catch {
          // Listener cleanup must not escape.
        }
        try {
          request.destroy();
        } catch {
          // Socket cleanup must not escape.
        }
        reject(error);
      };
      const onParent = () => {
        try {
          request.destroy();
        } catch {
          // Abort listeners must not throw.
        }
        // Settle on a later turn so the verification response can be written
        // while this RPC call is still the in-flight task.
        setImmediate(() => fail(cancelled()));
      };
      request.on("timeout", () => fail(new Error("request timeout")));
      request.on("error", (error: NodeJS.ErrnoException) => {
        if (parent?.aborted || ethersSignal?.cancelled) return;
        fail(error instanceof Error ? error : new Error("request failed"));
      });
      try {
        parent?.addEventListener("abort", onParent, { once: true });
        if (parent?.aborted) onParent();
        ethersSignal?.addListener(() => {
          try {
            request.destroy();
          } catch {
            // Ethers cancellation must not throw out of this hook.
          }
          fail(cancelled());
        });
      } catch {
        fail(cancelled());
        return;
      }
      const payload = req.body;
      if (payload) request.write(Buffer.from(payload));
      request.end();
      request.once("response", (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => {
          if (parent?.aborted || ethersSignal?.cancelled) {
            fail(cancelled());
            return;
          }
          chunks.push(Buffer.from(chunk));
        });
        response.on("error", (error: Error) => fail(error));
        response.on("end", () => {
          if (settled) return;
          settled = true;
          try {
            parent?.removeEventListener("abort", onParent);
          } catch {
            // Listener cleanup must not change the response.
          }
          const rejected = rejectedRpcStatus(response.statusCode ?? 0);
          if (rejected) {
            try {
              request.destroy();
            } catch {
              // Socket cleanup must not change the rejection.
            }
            reject(new Error(rejected));
            return;
          }
          try {
            let body = chunks.length > 0 ? Buffer.concat(chunks) : null;
            if (String(response.headers["content-encoding"] ?? "") === "gzip" && body) {
              body = gunzipSync(body);
            }
            const headers: Record<string, string> = {};
            for (const [name, value] of Object.entries(response.headers)) {
              if (value === undefined) continue;
              headers[name] = Array.isArray(value) ? value.join(", ") : String(value);
            }
            resolve({
              statusCode: response.statusCode ?? 0,
              statusMessage: response.statusMessage ?? "",
              headers,
              body: body ? new Uint8Array(body) : null,
            });
          } catch (error) {
            reject(error instanceof Error ? error : new Error("bad response"));
          }
        });
      });
    });
  };
}

export function safeDestroy(provider: { destroy(): void }): void {
  try {
    provider.destroy();
  } catch {
    // Provider cleanup must not escape an abort listener or a finally block.
  }
}

export function openJsonRpcProvider(
  url: string,
  network: number,
  signal?: AbortSignal,
): { provider: JsonRpcProvider; stop: () => void } {
  const request = new FetchRequest(url);
  request.timeout = 12_000;
  request.getUrlFunc = createAbortableGetUrl(signal);
  const provider = new JsonRpcProvider(request, network, { staticNetwork: true });
  const onAbort = () => {
    safeDestroy(provider);
  };
  if (signal && !signal.aborted) signal.addEventListener("abort", onAbort, { once: true });
  return {
    provider,
    stop: () => {
      try {
        signal?.removeEventListener("abort", onAbort);
      } catch {
        // Listener cleanup must not escape.
      }
      safeDestroy(provider);
    },
  };
}
