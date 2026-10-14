# Production verifier runtime

This document describes how to run the AI4 domain verifier as a local process behind a reverse proxy. It is scaffolding. It does not deploy a machine, create DNS records, write domain records, change custody, or change proof status rules.

The process is still the read-only verifier in `server.ts`. Protocol statuses stay `unavailable`, `declared`, `verified`, `conflict`, and `unsupported`.

## Topology

```text
public client
  -> TLS reverse proxy (80/443)
    -> node dist/server.js on 127.0.0.1:8787
      -> Polygon read, optional Unstoppable HTTP, manifest HTTPS
```

The public edge is the proxy. The Node process is not the public listener. Operators terminate TLS in the proxy and forward GET, HEAD, and OPTIONS to loopback. v0.1 has no application authentication.

An example proxy is `ops/nginx/verify-api.conf.example`. An example process unit is `ops/systemd/ai4-verifier.service.example`. Placeholder environment is `ops/ai4-verifier.env.example`. None of these files are installed by this repository.

## Bind model

`HOST` defaults to `127.0.0.1`. `PORT` defaults to `8787`. Leave the process on loopback and publish only the proxy. Setting `HOST` is an explicit operator choice. Binding the process to a public address skips the proxy limits in the example and is not the layout described here.

## Configuration

The process reads environment variables at startup. Blank values use the defaults. Invalid values mark the process not ready. Field names may be logged. Secret values are not.

| Variable | Default | Role |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Listen address |
| `PORT` | `8787` | Listen port |
| `POLYGON_RPC_URL` | unset | Polygon RPC. Replaces the public list. Not logged. `https://` is accepted. Plain `http://` is accepted only for `localhost`, `127.0.0.1`, and `::1`. |
| `UD_API_KEY` | unset | Optional Resolution API key. Not logged. |
| `AI4_FETCH_PIN_LOG` | off | Set to `1` only for debug pin lines on stderr. Any other set value is invalid. |
| `AI4_BUILD_VERSION` | `0.1.0` | Build version reported by `/healthz` |
| `AI4_BUILD_COMMIT` | unset | Hex commit. The version header uses the first 7 characters. |
| `AI4_BUILD_TIME` | unset | UTC timestamp `YYYY-MM-DDTHH:MM:SSZ` |
| `AI4_MAX_CONCURRENT_VERIFY` | `20` | Verification concurrency cap |
| `AI4_MAX_VERIFY_MS` | `75000` | Hard wall-clock budget for one verification |
| `AI4_ALLOWED_ORIGIN` | `https://www.thesingulant.ai` | Single browser origin. No wildcard. |

`AI4_FETCH_PIN_LOG` is debug-only. Do not set it in CI. The pin line is not part of the verification JSON.

A bad `HOST` or `PORT` stops the process before listen, because it cannot bind. Any other invalid setting still listens, `/healthz` stays up, and `/readyz` returns 503. Verification requests then return 503 until the environment is fixed and the process is restarted.

## Health and readiness

`GET /healthz` is liveness. It returns 200 with `ok`, `service`, `version`, `commit`, and `built_at`. It does not resolve a name, fetch a manifest, or call Polygon.

`GET /readyz` is local readiness. It returns 200 when the process is configured and accepting work. It returns 503 when configuration is invalid or the process is draining. It does not call architect.ai4, Polygon, Unstoppable, DNS, or a manifest host.

Both stay available when verification slots are full.

## Concurrency and verification budget

Only `/verify/{name}` takes a slot. The cap defaults to 20. There is no queue. The next verification after the cap returns HTTP 429 without `Retry-After`. `/healthz` and `/readyz` do not take a slot.

Each verification also has a wall-clock budget, default 75 seconds. That budget is separate from the per-hop manifest timeout. When the budget expires, leftover network work is aborted and the HTTP result is the existing protocol status `unavailable` with HTTP 422. The HTTP 422 can be sent at the budget. The concurrency slot stays occupied until that verification task settles, so timed-out work cannot accumulate past the cap. If the read has not finished, owner, namehash, and manifest fields are null. The JSON does not include a stack trace, a timeout class name, or a new status word.

The per-hop manifest timeout stays 12 seconds. Pinning, digest checks, and owner binding are unchanged.

## Manifest DNS

Manifest hostnames are resolved with an explicit DNS `Resolver`: A answers first, then AAAA. `/etc/hosts` and resolver search domains are not used. Pinning checks are unchanged. Details are in `SECURITY.md` under "Manifest DNS resolution".

## Outbound JSON-RPC

Polygon reads use `JsonRpcProvider` with a custom transport (`src/rpc-transport.ts`). Each RPC request has a 12 second timeout and is cancelled when the verification is aborted.

- A 3xx response is rejected. The transport never follows `Location`.
- A 429 response is rejected immediately. The transport does not let the provider sleep and retry, so a rate-limited RPC cannot hold a concurrency slot past `AI4_MAX_VERIFY_MS`. The verification fails closed through the normal error path, with no new status word.

## Client disconnect

If the client closes the connection before the response is written, the verification is aborted. The abort reaches UNS, RPC, and manifest requests through the same signal as the verification budget. The concurrency slot is released when the aborted task settles. Nothing is written to the closed connection, and the log line records `http_status` 499.

## CORS and version header

Browser calls are allowed from `AI4_ALLOWED_ORIGIN` only. The origin must be `https://`. Plain `http://` is accepted only for `localhost`, `127.0.0.0/8`, and `[::1]`, for local development. Any other `http://` origin is invalid configuration and marks the process not ready. Methods are GET, HEAD, and OPTIONS. Credentials are not allowed. A missing `Origin` is a normal non-browser call and receives no `Access-Control-Allow-Origin`. A different `Origin` also receives no `Access-Control-Allow-Origin`. Responses include `Vary: Origin`. OPTIONS returns 204. A preflight from the allowed origin gets `Access-Control-Allow-Headers: Accept` only. The verifier takes no request body, so `Content-Type` is not allowed, and `Authorization` is not an allowed request header in v0.1.

API responses include `X-AI4-Verifier-Version` as `<version>+<sha7>`. When no commit is set, the suffix is `unknown`. The header is not a filesystem path and does not carry secrets.

## Rate limiting

Two limits stack:

1. The process cap above, which returns 429 with no queue and no `Retry-After` header. The process cannot know when a slot will free, because an in-flight verification may run for up to `AI4_MAX_VERIFY_MS`, so it does not suggest a retry time.
2. The example proxy, which allows 10 requests per minute per client IP, burst 5, and 8 concurrent connections per IP. Over the limit, the example returns 429 and `Retry-After: 60`.

`/healthz` and `/readyz` in the example are not on that public counter, so a probe does not consume the name-verification budget. They have a separate connection cap of 32 per client address. Direct loopback checks also skip the proxy counter. The proxy allows GET, HEAD, and OPTIONS, rejects other methods, and rejects request bodies. Port 80 redirects to `https://` plus the configured server name, and it rejects a different Host. `X-Forwarded-For` is the immediate client address. `proxy_connect_timeout` is 5 seconds. `proxy_read_timeout` and `proxy_send_timeout` are 90 seconds, which is longer than the 75 second verification budget. The example does not enable a proxy cache.

## Logging

Verification lines are JSON on stdout:

`timestamp`, `name`, `http_status`, `proof_status`, `latency_ms`, `transport_failure`, `version`.

`name` is the normalized `.ai4` name, or `invalid` when the path is not a name. `transport_failure` is `timeout`, `transport`, `http`, or null. It is a category, not a payload.

Startup and drain lines are separate JSON events. They include the version token, host, and port. They do not include `POLYGON_RPC_URL`, `UD_API_KEY`, or request headers.

Not logged by default: API keys, RPC URLs, query secrets, `Authorization`, the manifest body, the DNS answer set, and the pinned IP. Pinned IP logging happens only when `AI4_FETCH_PIN_LOG=1`, and then only as the existing stderr debug line.

## Graceful shutdown

On `SIGTERM` or `SIGINT` the process stops taking new verification work, `/readyz` returns 503, and in-flight verification may finish until the verification budget elapses. The example unit uses `TimeoutStopSec=90` and `KillSignal=SIGTERM`. `TimeoutStopSec` must exceed `AI4_MAX_VERIFY_MS` (default 75 seconds) with some margin. Otherwise systemd sends SIGKILL during the drain and in-flight requests are cut off. Raise both together. A clean stop exits 0. If shutdown fails, the process logs a `shutdown_error` line and exits nonzero. A second signal during drain exits nonzero immediately. `/healthz` can still report liveness during the first-signal drain.

## Security boundary

The verifier checks declaration, manifest bytes, schema, subject, issuer name, and UNS owner. It does not decide truth, trust, safety, authorization, or endorsement. See `SECURITY.md` for the manifest pin and the limits that remain.

v0.1 does not authenticate callers. The proxy should be the only public path. The example strips `Authorization` and `Cookie` on the way to the process. CORS is a browser control, not access control.

Manifest pinning still applies inside the process. The firewall notes below are a second layer for the host. They do not replace the pin.

## Firewall

This section is documentation. This repository does not ship a script that changes a live firewall.

Inbound:

- Allow TCP 80 and TCP 443 from the public internet to the proxy.
- Allow SSH only from operator IP addresses that you choose.
- Reject other inbound traffic.
- Keep the Node process on loopback so it is not a second public listener.

Outbound, as defense in depth:

- Allow DNS (UDP and TCP 53) only to the resolver IP you choose.
- Allow TCP 443 to public addresses.
- Reject private, loopback, link-local, and metadata ranges, including `10.0.0.0/8`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`, multicast `224.0.0.0/4`, IPv6 `::1/128`, `fc00::/7`, and `fe80::/10`.
- Include the metadata address `169.254.169.254` by rejecting link-local, not by naming a cloud vendor in an allow list.

Apply the private-range reject before the public 443 allow, or a broad 443 allow will also open those ranges. Confirm the operator SSH addresses are present before you install a policy that would lock you out. The addresses `203.0.113.10` and `192.0.2.53` below are documentation ranges, not a deployment.

```text
# Documentation example only. Not applied by this repository.
# inbound
tcp dport { 80, 443 } accept
tcp dport 22 ip saddr { 203.0.113.10 } accept
ct state established,related accept
reject

# outbound
ip daddr { 10.0.0.0/8, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10, 224.0.0.0/4 } reject
ip6 daddr { ::1/128, fc00::/7, fe80::/10 } reject
udp dport 53 ip daddr 192.0.2.53 accept
tcp dport 53 ip daddr 192.0.2.53 accept
tcp dport 443 accept
ct state established,related accept
reject
```

### Hostname allowlists

A list of allowed hostnames is a weak egress control.

- The name is not the address. After DNS, the socket connects to an address the allowlist may never have recorded.
- DNS answers change. An allowed name can move to a new address.
- A poisoned resolver can hand out an address the name list cannot classify.
- Metadata endpoints are IP addresses. A hostname list does not block them.
- SNI and the Host header can name an allowed host while the TCP destination is somewhere else, if that client does not pin.
- The manifest client pins one validated address per hop and does not look that hop up again. ERC-8004 registration fetches use the same pinned client. Polygon RPC uses the hardened JSON-RPC transport. Unstoppable API reads use the pinned client fixed to https://api.unstoppabledomains.com with redirects rejected and a 1 MiB cap. A hostname allowlist in front of those clients does not give them the manifest pin.
- Allowing a public RPC hostname does not freeze the addresses that name uses.

Use address policy on the host for those ranges, and keep the manifest pin described in `SECURITY.md`.

## Deploy layout

```text
/opt/ai4-resolver/releases/<version-or-sha>/
/opt/ai4-resolver/current -> releases/<version-or-sha>
```

Operator flow, not run by this repository:

1. Unpack the release into `/opt/ai4-resolver/releases/<version-or-sha>/`.
2. Install dependencies. If the tree already contains `dist/`, `npm ci --omit=dev --ignore-scripts` avoids compiling on the host. If it does not, run `npm ci`, then `npm run build`. `npm ci --omit=dev` alone is not enough to compile, because TypeScript is a dev dependency and `prepare` runs the compiler.
3. Point `current` at that release: `ln -sfn /opt/ai4-resolver/releases/<version-or-sha> /opt/ai4-resolver/current`.
4. Restart the process: `systemctl restart ai4-verifier`.
5. Check loopback health and readiness.
6. Run the smoke command below.

The unit's `WorkingDirectory` is `/opt/ai4-resolver/current`. `ExecStart` is `/usr/bin/node dist/server.js`. Adjust the Node path if the binary lives elsewhere. The environment file lives outside the release tree, so a symlink flip does not rotate secrets.

## Rollback

Point `current` at the previous release, restart, and check health:

```text
ln -sfn /opt/ai4-resolver/releases/<previous> /opt/ai4-resolver/current
systemctl restart ai4-verifier
curl -fsS http://127.0.0.1:8787/healthz
curl -fsS http://127.0.0.1:8787/readyz
```

Rollback does not change DNS, custody, or on-chain records. It only selects which unpacked tree the process starts from.

## Smoke tests

Against a process that is already listening:

```text
node ops/smoke-verifier.mjs http://127.0.0.1:8787
```

`AI4_VERIFIER_URL` may be set instead of the argument. The script checks:

- Every request uses a 90 second timeout and does not follow redirects. A 3xx response fails the check that receives it.
- `GET /healthz` returns 200, `ok: true`, `service: "ai4-domain-resolver"`, a non-empty `version`, and both `commit` and `built_at` keys.
- `GET /readyz` returns 200 with `ok: true`.
- `GET /verify/not-a-name` returns exactly 400.
- `GET /verify/ordinary-unchecked.ai4` passes only as 400 with `error: "verification_failed"`, or 422 with a proof status of `unavailable`, `declared`, `conflict`, or `unsupported`. 200, 429, any 5xx, and any other status fail the smoke.
- Every response carries `X-AI4-Verifier-Version` in the form `<version>+<7 alphanumeric characters>`, with no path separators.
- No body contains a `stack` field, `node:internal`, `AbortError`, or a stack frame such as `at file:1:2`.

It does not embed credentials and it does not require `architect.ai4` to be verified. A 400 result for an unregistered ordinary name is a successful smoke of this build.

## Preview and live

The website Verify page has two surfaces.

The live result is protocol JSON from a connected verifier for the name the visitor asked about. For live `architect.ai4` today, absent proof records stay protocol status `unavailable`. The page may show the UI headline DOMAIN ACTIVATION PENDING. That headline is not a protocol status.

The simulation panel is labeled SIMULATED / NOT ON-CHAIN. Fixture verification and the prepared manifest run there. A `verified` status inside that panel is not live domain verification.

This process is the connected verifier when a page is pointed at it. The live process must be started without injected fixtures. The simulation panel can sit beside a live result. They are not the same result.

An operator can also run this same build on a private machine as a preview smoke. That process still binds to loopback unless `HOST` is changed. It is not the public site. A later public edge is the same program behind the proxy, with the production environment file. Protocol behavior does not change between those processes. This repository does not create either hostname and does not switch the website.

## What this scaffolding does not do

- No deployment and no VPS provisioning
- No DNS writes and no changes to architect.ai4 records
- No custody changes
- No protocol status changes, pinning changes, digest rule changes, or owner binding changes
- No forced `AI4_FETCH_PIN_LOG` in CI
- No secrets in the examples
