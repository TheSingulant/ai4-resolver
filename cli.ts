#!/usr/bin/env node
/**
 * ai4-resolve — read-only .ai4 → AgentProfile CLI.
 * Does not write Unstoppable records or sign transactions.
 */

import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parseFixture, resolveAgent, ResolveError } from "./src/resolve.js";
import type { AgentProfile, ServiceSlot } from "./src/types.js";

export function abbreviateAddress(value: string): string {
  if (!/^0x[0-9a-fA-F]{40}$/.test(value)) return value;
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}

function line(label: string, value: string): string {
  return `  ${label}: ${value}`;
}

function serviceLines(title: string, slot: ServiceSlot): string[] {
  const rows = [`  ${title}: ${slot.status}`];
  if (slot.endpoint) rows.push(`    endpoint: ${slot.endpoint}`);
  if (slot.version) rows.push(`    version: ${slot.version}`);
  if (slot.source !== "none") rows.push(`    source: ${slot.source}`);
  if (slot.a2a_agent_card_url) {
    rows.push(
      `    agent card: ${slot.a2a_agent_card_url}${slot.a2a_agent_card_derived ? " (derived for display)" : ""}`,
    );
  }
  if (slot.drift) {
    rows.push(`    drift erc8004: ${slot.drift.erc8004 ?? "none"}`);
    rows.push(`    drift unstoppable: ${slot.drift.unstoppable ?? "none"}`);
  }
  for (const note of slot.notes) rows.push(`    note: ${note}`);
  return rows;
}

export function formatHuman(profile: AgentProfile): string {
  const owner = profile.resolution.owner ? abbreviateAddress(profile.resolution.owner) : "unavailable";
  const nftOwner = profile.identity.nft_owner ? abbreviateAddress(profile.identity.nft_owner) : "unavailable";
  const lines: string[] = [];
  if (profile.simulation) {
    lines.push(profile.simulation.label, "");
  }
  lines.push(
    "NAME",
    line("name", profile.name),
    line("chain", `${profile.resolution.chain} (${profile.resolution.chain_name})`),
    line("naming service", profile.resolution.naming_service),
    line("owner", owner),
    line("resolution", profile.resolution.status),
    line("source", profile.resolution.source),
    "",
    "IDENTITY",
    line("standard", profile.identity.standard),
    line("status", profile.identity.status),
    line("caip19", profile.identity.caip19 ?? "unavailable"),
    line("agent registry", profile.identity.agent_registry ?? "unavailable"),
    line("agent id", profile.identity.agent_id ?? "unavailable"),
    line("agent uri", profile.identity.agent_uri ?? "unavailable"),
    line("nft owner", nftOwner),
    line("agent wallet", profile.identity.agent_wallet.address ?? "unavailable"),
    line("agent wallet status", profile.identity.agent_wallet.status),
    "",
    "PAYMENT ADDRESSES",
    line("status", profile.wallets.status),
  );
  if (profile.wallets.payment.length === 0) {
    lines.push("  none");
  } else {
    for (const payment of profile.wallets.payment) {
      lines.push(`  ${payment.record_key}: ${payment.address}`);
    }
  }
  lines.push("", "SERVICES", line("catalog", profile.services.catalog_authority));
  lines.push(...serviceLines("mcp", profile.services.mcp));
  lines.push(...serviceLines("a2a", profile.services.a2a));
  lines.push(...serviceLines("web", profile.services.web));
  if (profile.services.other.length === 0) {
    lines.push("  other: none");
  } else {
    for (const service of profile.services.other) {
      lines.push(`  other ${service.name}: ${service.endpoint}`);
    }
  }
  lines.push(
    "",
    "TRUST",
    ...serviceLines("proof", profile.trust.proof),
    line("proof manifest", profile.trust.proof_manifest.status),
    line("proof manifest uri", profile.trust.proof_manifest.uri ?? "unavailable"),
    line("proof manifest subject", profile.trust.proof_manifest.subject_name ?? "unavailable"),
    line("domain binding rule", profile.trust.proof_manifest.domain_binding.rule),
    line("domain name", profile.trust.proof_manifest.domain_binding.name),
    line("domain namehash", profile.trust.proof_manifest.domain_binding.namehash ?? "unavailable"),
    line("supportedTrust", profile.trust.supported_trust.status),
  );
  if (profile.trust.supported_trust.values.length === 0) {
    lines.push("  supportedTrust values: none");
  } else {
    lines.push(`  supportedTrust values: ${profile.trust.supported_trust.values.join(", ")}`);
  }
  lines.push("  note: supportedTrust is a declaration, not verified safety.");
  lines.push(
    "",
    "AUTHORITY",
    line("status", profile.authority.status),
    line("policy", profile.authority.policy ?? "unavailable"),
    "  note: Authority is declared policy, not identity and not production authorization.",
    "",
    "BINDING STATUS",
    line("status", profile.binding.status),
    line("rule", profile.binding.rule),
    line(
      "owners checksum-equal",
      profile.binding.owners_checksum_equal === null ? "n/a" : String(profile.binding.owners_checksum_equal),
    ),
    "  note: Same-address match is a demo control binding. It is not sufficient for trust.",
    "",
    "STATUS",
    line("overall", profile.status.overall),
  );
  for (const note of profile.status.notes) lines.push(`  note: ${note}`);
  lines.push("");
  return lines.join("\n");
}

interface CliArgs {
  name: string | null;
  json: boolean;
  fixture: string | null;
  help: boolean;
}

export function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { name: null, json: false, fixture: null, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--json") args.json = true;
    else if (token === "--help" || token === "-h") args.help = true;
    else if (token === "--fixture") {
      const next = argv[index + 1];
      if (!next || next.startsWith("--")) throw new ResolveError("usage", "--fixture requires a path");
      args.fixture = next;
      index += 1;
    } else if (token.startsWith("--")) {
      throw new ResolveError("usage", `Unknown option ${token}`);
    } else if (!args.name) {
      args.name = token;
    } else {
      throw new ResolveError("usage", `Unexpected argument ${token}`);
    }
  }
  return args;
}

const HELP = `ai4-resolve <name.ai4> [--json] [--fixture <path>]

Read-only resolver. Does not write domain records or sign transactions.

  ai4-resolve architect.ai4
  ai4-resolve architect.ai4 --json
  ai4-resolve architect.ai4 --fixture examples/architect.ai4.simulated-linked.json

POLYGON_RPC_URL   optional Polygon RPC override
UD_API_KEY        optional Resolution API key (server-side). Never printed.
AI4_LIVE=1        enables the live network test
`;

export async function main(argv: string[]): Promise<number> {
  try {
    const args = parseArgs(argv);
    if (args.help || (!args.name && !args.fixture)) {
      process.stdout.write(HELP);
      return args.help ? 0 : 2;
    }
    const fixture = args.fixture ? parseFixture(JSON.parse(await readFile(args.fixture, "utf8"))) : undefined;
    const name = args.name ?? fixture?.name;
    if (!name) {
      process.stdout.write(HELP);
      return 2;
    }
    const profile = await resolveAgent(name, {
      fixture,
      rpcUrl: process.env.POLYGON_RPC_URL ?? null,
      udApiKey: process.env.UD_API_KEY ?? null,
    });
    process.stdout.write(args.json ? `${JSON.stringify(profile, null, 2)}\n` : formatHuman(profile));
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    return error instanceof ResolveError && error.code === "usage" ? 2 : 1;
  }
}

const invoked = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invoked) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`${message}\n`);
      process.exit(1);
    },
  );
}
