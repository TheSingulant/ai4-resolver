# Security

## Manifest fetch pinning

The verifier fetches AI⁴ proof manifests over HTTPS. For the initial URL and for every redirect hop, independently, it:

1. Parses the URL and requires HTTPS with no userinfo.
2. Resolves the hostname once with an explicit DNS `Resolver` (`node:dns/promises`). See "Manifest DNS resolution" below.
3. Checks every returned address against the private and special-use policy. Loopback, private, link-local, documentation, test-net, and other rejected ranges are never used. If every address is rejected, the proof status is `unavailable`.
4. Opens one TCP and TLS connection to the first remaining validated address, IPv4 or IPv6. The socket destination is that exact address. Connection setup does not look the hostname up again.
5. Keeps the original hostname as the TLS server name (SNI) and as the name checked on the certificate. Certificate verification stays enabled.
6. Sends that original hostname in the Host header. The header is not rewritten to the connected IP.

A redirect is a new URL. It must be HTTPS, it must not contain userinfo, and its hostname is resolved, validated, and pinned on its own. An earlier hop's address is not reused for a new hostname. The redirect cap is unchanged.

Transport failure, timeout, a rejected address, a bad certificate, a non-JSON media type, or a body over 256 KiB stays the protocol status `unavailable`. Pinning does not add statuses.

The CLI and the built-in server use this pinned client. A caller may pass a fetch implementation into `verifyProofDeclaration` to replace the HTTP exchange in tests. That replacement still runs after URL and DNS policy checks. The server and CLI do not pass one.

`AI4_FETCH_PIN_LOG=1` writes hop, hostname, selected address, and address family to stderr for operators. Those fields are not part of the verification JSON.

## Manifest DNS resolution

The default manifest lookup (`src/manifest-dns.ts`) creates a `Resolver` from `node:dns/promises` for each hostname and sends an A query and an AAAA query in parallel. It does not call `dns.lookup` or `getaddrinfo`.

- Order: all A answers are listed first, then all AAAA answers. The pin takes the first address in that list that passes the IP policy, so a public IPv4 address is preferred over IPv6 when both exist.
- If one query fails and the other answers, the answers that arrived are used. If neither query returns an address, the result is `manifest_host_rejected`, which stays protocol status `unavailable`.
- No hosts file. `/etc/hosts` and other NSS sources are not consulted. A hosts-file entry cannot point a manifest hostname at a local address.
- No search domains. The hostname is queried as given. `search` and `ndots` settings are not applied, so a short name is not expanded into an internal domain.
- Servers. The resolver uses the DNS servers configured for the host. Tests may pass explicit servers.
- Abort. The verification signal cancels pending queries.
- IP literals in a manifest URL skip DNS and go straight to the IP policy.

The pin checks are unchanged by this resolver: every answer is checked against the private and special-use policy, the socket connects only to the selected validated address, and redirects are resolved and pinned independently.

## What pinning does not remove

Pinning closes the gap between this process's DNS answer and this process's TCP connect. It does not eliminate SSRF. It is not a trust, truth, safety, or authorization verdict.

- Proxy environment variables. The manifest client calls `node:https` directly. It does not honor `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY`, or the lowercase forms. Global `fetch` is not used for manifest retrieval, including where a Node build wires `fetch` to an environment proxy. A proxy would resolve the name again after the pin. Do not put a proxy agent in front of this client and expect the pin to hold.
- DNS cache and resolver trust. The manifest client queries the DNS servers configured for the host (normally from `/etc/resolv.conf`). A stub cache, a recursive resolver, or a compromised upstream can return a stale or hostile answer. The client connects to the answer it was given. It does not prove that answer is the name's current authoritative address.
- First validated address only. Public addresses are taken in resolver order. The first one that passes policy is used. There is no second attempt, no Happy Eyeballs race, and no failover to a later address. If that socket fails, the status is `unavailable`.
- HTTP library behavior. The pin is `https.request` with the destination set to the validated IP, `servername` set to the hostname, and `rejectUnauthorized` left on. Switching the manifest client back to global `fetch`, to an HTTP client that looks up the hostname itself, or to a proxy dispatcher would open the check-then-connect window again.
- Platform sockets. The address family comes from the validated IP. Delivery still depends on the host routing table, firewall, and IPv6 support. Pinning cannot stop a platform that ignores a literal destination.
- Compromised public DNS. An address in public space passes the IP policy. An attacker who can hand out a public address they control can receive the TCP connection. TLS still requires a certificate for the original hostname, unless a CA in the trust store is itself misused.
- Malicious public endpoints. A reachable public host can serve a hostile body, redirect to another public host, or stall until the 12 second deadline. Size, media type, digest, schema, subject, issuer, and owner checks still apply to bytes that arrive. They do not make the endpoint honest.
- Redirects to other public names. Those hops are fetched after their own lookup and pin, up to the existing redirect limit. Rejection of private, loopback, and link-local targets does not imply the next public host is safe.
- Other HTTP in this process. ERC-8004 registration documents (https and ipfs gateway) use the same pinned client as manifests: https only, validated public address per hop, at most 5 redirects, 512 KB cap after decompression, JSON media types only, proxy variables ignored, abort and verify budget honored. Polygon JSON-RPC uses only the hardened transport in src/rpc-transport.ts. Unstoppable Domains Resolution and Profile API reads use the same pinned client, fixed to the https://api.unstoppabledomains.com origin, with no redirects (any 3xx fails and Location is never contacted), JSON media types only, a 1 MiB (1,048,576 byte) cap before parsing, a 12 s timeout plus the verification signal, and the API key sent on that single request only. No production file calls global fetch. tests/outbound-boundary.test.ts enforces these boundaries over the production build.
- Where the server listens. The built-in server binds to `127.0.0.1` unless `HOST` is set. Exposing it beyond loopback does not remove the limits above.

SSRF into loopback, private, link-local, and other special-use ranges is the threat the pin is aimed at. That threat is reduced for the manifest client. It is not closed for every network call in the process, and a public route is still a route the verifier will take.
