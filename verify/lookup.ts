/**
 * Read-only .ai4 identity lookup plus a direct presence read of ai4.proof keys.
 * The presentation path does not promote or independently verify a manifest.
 * No signatures and no record writes.
 */

import { Interface } from "ethers";
import { openJsonRpcProvider } from "../src/rpc-transport.js";
import { ResolveError, resolveAgent } from "../src/resolve.js";
import {
  PROXY_READER,
  PUBLIC_POLYGON_RPCS,
  emptyRecords,
  normalizeAi4Name,
  unsNamehash,
} from "../src/uns.js";
import type { LiveLookup } from "./app.js";

const PROOF_KEYS = ["ai4.proof", "ai4.proof.sha256"] as const;

const PROOF_READER_ABI = [
  "function getData(string[] keys, uint256 tokenId) view returns (address resolver, address owner, string[] values)",
];

export class LookupError extends Error {
  readonly code: "invalid_input" | "transport";

  constructor(code: "invalid_input" | "transport", message: string) {
    super(message);
    this.name = "LookupError";
    this.code = code;
  }
}

/** Preview-only proof key read. Uses the same hardened JSON-RPC transport as the verifier. */
export async function readProofKeys(
  name: string,
  rpcUrl: string | null,
  signal?: AbortSignal,
): Promise<Record<string, string>> {
  const tokenId = BigInt(unsNamehash(name).decimal);
  const iface = new Interface(PROOF_READER_ABI);
  const data = iface.encodeFunctionData("getData", [PROOF_KEYS, tokenId]);
  const urls = rpcUrl ? [rpcUrl] : [...PUBLIC_POLYGON_RPCS];
  const errors: string[] = [];
  for (const url of urls) {
    if (signal?.aborted) break;
    const { provider, stop } = openJsonRpcProvider(url, 137, signal);
    try {
      const raw = await provider.call({ to: PROXY_READER, data });
      const decoded = iface.decodeFunctionResult("getData", raw);
      const values = (decoded[2] as string[]).map((value) => String(value));
      return emptyRecords(PROOF_KEYS, values);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push((rpcUrl ? message.split(url).join("POLYGON_RPC_URL") : message).slice(0, 180));
    } finally {
      stop();
    }
  }
  throw new LookupError("transport", `Proof record read failed. ${errors.join(" | ")}`);
}

export async function lookupName(
  input: string,
  options: { rpcUrl?: string | null } = {},
): Promise<LiveLookup> {
  let name: string;
  try {
    name = normalizeAi4Name(input);
  } catch {
    throw new LookupError("invalid_input", "Input error. Enter one second-level .ai4 name.");
  }

  const rpcUrl = options.rpcUrl ?? null;
  try {
    const profile = await resolveAgent(name, { rpcUrl });
    let proofRead: "ok" | "failed" = "ok";
    let records: Record<string, string> = {};
    try {
      records = await readProofKeys(name, rpcUrl);
    } catch {
      proofRead = "failed";
    }
    return {
      context: "live",
      verifierConnected: false,
      name,
      found: true,
      proofRead,
      proofRecords: {
        "ai4.proof": records["ai4.proof"] ?? null,
        "ai4.proof.sha256": records["ai4.proof.sha256"] ?? null,
      },
      identity: {
        normalizedName: profile.name,
        chain: `${profile.resolution.chain} (${profile.resolution.chain_name})`,
        registry: profile.resolution.registry,
        tokenId: profile.resolution.token_id,
        namehash: profile.resolution.namehash,
        owner: profile.resolution.owner,
        resolver: profile.resolution.resolver,
      },
      identityBinding: profile.binding.status,
      notes:
        proofRead === "failed"
          ? ["Proof record read failed. Missing proof is not shown as verified."]
          : [
              "Proof records are the ai4.proof and ai4.proof.sha256 values from a read-only ProxyReader getData call. This surface does not use a manifest result to promote the live proof status.",
            ],
    };
  } catch (error) {
    if (error instanceof ResolveError && error.code === "not_found") {
      return {
        context: "live",
        verifierConnected: false,
        name,
        found: false,
        proofRead: "ok",
        proofRecords: { "ai4.proof": null, "ai4.proof.sha256": null },
        identity: null,
        identityBinding: "unavailable",
        notes: [`${name} is not a registered .ai4 name.`],
      };
    }
    if (error instanceof LookupError) throw error;
    throw new LookupError("transport", "Live resolution is unavailable.");
  }
}
