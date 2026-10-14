/**
 * Process configuration for the verification server.
 * Parsed values are either safe to keep or rejected by field name.
 * Secret values are never copied into error text.
 */

export const PACKAGE_VERSION = "0.1.0";
export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = 8787;
export const DEFAULT_MAX_CONCURRENT_VERIFY = 20;
export const DEFAULT_MAX_VERIFY_MS = 75_000;
export const DEFAULT_ALLOWED_ORIGIN = "https://www.thesingulant.ai";

export interface VerifierRuntime {
  buildVersion: string;
  buildCommit: string | null;
  buildTime: string | null;
  versionHeader: string;
  maxConcurrentVerify: number;
  maxVerifyMs: number;
  allowedOrigin: string;
  configValid: boolean;
}

export interface LoadedVerifierConfig {
  ok: boolean;
  errors: string[];
  bindable: boolean;
  host: string;
  port: number;
  rpcUrl: string | null;
  udApiKey: string | null;
  pinLog: boolean;
  runtime: VerifierRuntime;
}

const VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$/;
const COMMIT_RE = /^[0-9a-fA-F]{7,64}$/;
const TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

function blank(value: string | undefined): boolean {
  return value === undefined || value.trim() === "";
}

function push(errors: string[], field: string): void {
  if (!errors.includes(field)) errors.push(field);
}

export function versionToken(version: string, commit: string | null): string {
  const sha = commit ? commit.slice(0, 7).toLowerCase() : "unknown";
  return `${version}+${sha}`;
}

function parseHost(value: string | undefined, errors: string[]): string {
  if (blank(value)) return DEFAULT_HOST;
  const host = value!.trim();
  if (host.length > 253 || /[\s/@\\]/.test(host) || host.includes("://") || host.includes("%")) {
    push(errors, "HOST");
    return DEFAULT_HOST;
  }
  return host;
}

function parsePort(value: string | undefined, errors: string[]): number {
  if (blank(value)) return DEFAULT_PORT;
  const raw = value!.trim();
  if (!/^[0-9]+$/.test(raw)) {
    push(errors, "PORT");
    return DEFAULT_PORT;
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    push(errors, "PORT");
    return DEFAULT_PORT;
  }
  return port;
}

function parsePositiveInt(
  value: string | undefined,
  field: string,
  fallback: number,
  max: number,
  errors: string[],
): number {
  if (blank(value)) return fallback;
  const raw = value!.trim();
  if (!/^[0-9]+$/.test(raw)) {
    push(errors, field);
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > max) {
    push(errors, field);
    return fallback;
  }
  return parsed;
}

function parseOrigin(value: string | undefined, errors: string[]): string {
  if (blank(value)) return DEFAULT_ALLOWED_ORIGIN;
  const raw = value!.trim();
  if (raw === "*" || raw.includes("*")) {
    push(errors, "AI4_ALLOWED_ORIGIN");
    return DEFAULT_ALLOWED_ORIGIN;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    push(errors, "AI4_ALLOWED_ORIGIN");
    return DEFAULT_ALLOWED_ORIGIN;
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) {
    push(errors, "AI4_ALLOWED_ORIGIN");
    return DEFAULT_ALLOWED_ORIGIN;
  }
  if (url.protocol === "http:" && !isLoopbackOriginHost(url.hostname)) {
    push(errors, "AI4_ALLOWED_ORIGIN");
    return DEFAULT_ALLOWED_ORIGIN;
  }
  if ((url.pathname !== "/" && url.pathname !== "") || url.search || url.hash) {
    push(errors, "AI4_ALLOWED_ORIGIN");
    return DEFAULT_ALLOWED_ORIGIN;
  }
  return url.origin;
}

/** Plain http browser origins are allowed only for localhost, 127.0.0.0/8, and [::1]. */
export function isLoopbackOriginHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host === "::1") return true;
  const parts = host.split(".");
  if (parts.length !== 4 || parts[0] !== "127") return false;
  return parts.every((part) => /^(0|[1-9][0-9]{0,2})$/.test(part) && Number(part) <= 255);
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

function parseRpcUrl(value: string | undefined, errors: string[]): string | null {
  if (blank(value)) return null;
  const raw = value!.trim();
  if (raw.length > 2048) {
    push(errors, "POLYGON_RPC_URL");
    return null;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    push(errors, "POLYGON_RPC_URL");
    return null;
  }
  if (url.username || url.password) {
    push(errors, "POLYGON_RPC_URL");
    return null;
  }
  if (url.protocol === "https:") return raw;
  if (url.protocol === "http:" && isLoopbackHost(url.hostname)) return raw;
  push(errors, "POLYGON_RPC_URL");
  return null;
}

function parseApiKey(value: string | undefined, errors: string[]): string | null {
  if (blank(value)) return null;
  const raw = value!.trim();
  if (raw.length > 512 || /[\s\u0000-\u001f\u007f]/.test(raw)) {
    push(errors, "UD_API_KEY");
    return null;
  }
  return raw;
}

function parsePinLog(value: string | undefined, errors: string[]): boolean {
  if (blank(value) || value!.trim() === "0") return false;
  if (value!.trim() === "1") return true;
  push(errors, "AI4_FETCH_PIN_LOG");
  return false;
}

function parseVersion(value: string | undefined, errors: string[]): string {
  if (blank(value)) return PACKAGE_VERSION;
  const raw = value!.trim();
  if (!VERSION_RE.test(raw)) {
    push(errors, "AI4_BUILD_VERSION");
    return PACKAGE_VERSION;
  }
  return raw;
}

function parseCommit(value: string | undefined, errors: string[]): string | null {
  if (blank(value)) return null;
  const raw = value!.trim();
  if (!COMMIT_RE.test(raw)) {
    push(errors, "AI4_BUILD_COMMIT");
    return null;
  }
  return raw.toLowerCase();
}

function parseBuildTime(value: string | undefined, errors: string[]): string | null {
  if (blank(value)) return null;
  const raw = value!.trim();
  if (!TIME_RE.test(raw) || Number.isNaN(Date.parse(raw))) {
    push(errors, "AI4_BUILD_TIME");
    return null;
  }
  return raw;
}

export function loadVerifierConfig(env: NodeJS.ProcessEnv): LoadedVerifierConfig {
  const errors: string[] = [];
  const host = parseHost(env.HOST, errors);
  const port = parsePort(env.PORT, errors);
  const buildVersion = parseVersion(env.AI4_BUILD_VERSION, errors);
  const buildCommit = parseCommit(env.AI4_BUILD_COMMIT, errors);
  const buildTime = parseBuildTime(env.AI4_BUILD_TIME, errors);
  const maxConcurrentVerify = parsePositiveInt(
    env.AI4_MAX_CONCURRENT_VERIFY,
    "AI4_MAX_CONCURRENT_VERIFY",
    DEFAULT_MAX_CONCURRENT_VERIFY,
    1_000,
    errors,
  );
  const maxVerifyMs = parsePositiveInt(
    env.AI4_MAX_VERIFY_MS,
    "AI4_MAX_VERIFY_MS",
    DEFAULT_MAX_VERIFY_MS,
    600_000,
    errors,
  );
  const allowedOrigin = parseOrigin(env.AI4_ALLOWED_ORIGIN, errors);
  const rpcUrl = parseRpcUrl(env.POLYGON_RPC_URL, errors);
  const udApiKey = parseApiKey(env.UD_API_KEY, errors);
  const pinLog = parsePinLog(env.AI4_FETCH_PIN_LOG, errors);
  const bindable = !errors.includes("HOST") && !errors.includes("PORT");
  return {
    ok: errors.length === 0,
    errors,
    bindable,
    host,
    port,
    rpcUrl,
    udApiKey,
    pinLog,
    runtime: {
      buildVersion,
      buildCommit,
      buildTime,
      versionHeader: versionToken(buildVersion, buildCommit),
      maxConcurrentVerify,
      maxVerifyMs,
      allowedOrigin,
      configValid: errors.length === 0,
    },
  };
}
