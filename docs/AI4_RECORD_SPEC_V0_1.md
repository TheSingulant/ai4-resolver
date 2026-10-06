# AI⁴ Proof Record Specification v0.1

Status: experimental.

## Purpose

Bind an `.ai4` name to a machine-readable proof manifest without making the naming layer itself the proof system.

The naming layer answers one question: **where is the proof manifest, and what exact bytes were declared?**

## Canonical UNS records

```text
ai4.proof         = <absolute HTTPS URI>
ai4.proof.sha256  = <64 lowercase hex characters>
```

Both records MUST be present for a declaration to be considered complete.

### `ai4.proof`

- MUST be an absolute `https://` URI.
- MUST NOT contain userinfo.
- SHOULD identify immutable or content-addressed bytes.
- MAY redirect, but verifiers MUST hash the final response body, not the URL string.

### `ai4.proof.sha256`

- MUST be exactly 64 lowercase hexadecimal characters.
- Represents SHA-256 over the raw response bytes returned for `ai4.proof`.
- No `0x` or `sha256:` prefix in v0.1.

## Manifest

The fetched document MUST conform to `schemas/ai4-proof-manifest-v1.schema.json`.

The manifest is intentionally small. It identifies the subject, issuer declaration, creation time, and the underlying evidence artifact. Domain ownership alone does not establish truth, trust, authorization, or safety.

## Resolution algorithm

1. Resolve the `.ai4` name through UNS.
2. Read `ai4.proof` and `ai4.proof.sha256`.
3. If neither exists, status is `unavailable`.
4. If only one exists, status is `conflict`.
5. Validate the URI and digest syntax.
6. Fetch the manifest.
7. SHA-256 the raw manifest bytes and compare to `ai4.proof.sha256`.
8. Parse and validate the manifest schema.
9. Require `manifest.subject.name` to match the normalized resolved name. Otherwise the result is `conflict`.
10. Require `manifest.issuer.type` to be `uns-name`. Otherwise the result is `conflict`.
11. Require `manifest.issuer.name` to match the normalized resolved name. Otherwise the result is `conflict`.
12. If `issuer.owner` is absent, the result remains `declared`.
13. If resolved owner context is absent, the result remains `declared`.
14. If `issuer.owner` and the resolved owner disagree, the result is `conflict`.
15. Only a full owner match permits `verified`.
16. Report verification facts separately from any policy or trust judgment.

## Status vocabulary

- `declared`: a syntactically valid pointer and digest are present, or integrity and name binding succeeded but owner binding is absent.
- `verified`: manifest bytes match `ai4.proof.sha256`, the schema is supported and valid, `subject.name` matches the normalized resolved name, `issuer.type` is `uns-name`, `issuer.name` matches the normalized resolved name, `issuer.owner` is present, and `issuer.owner` matches the resolved UNS owner.
- `conflict`: records disagree, the digest fails, the manifest is invalid, or subject, issuer, or owner binding disagrees.
- `unavailable`: no AI⁴ proof declaration exists or the manifest could not be retrieved.
- `unsupported`: a future incompatible schema/version is encountered.

## Security model

AI⁴ v0.1 does **not** assert that:

- ownership of an `.ai4` name proves a claim true;
- the domain owner is authorized to act for another person or organization;
- an endpoint is safe to call;
- an ERC-8004 identity is trustworthy;
- a payment wallet is an authority wallet.

The record is a deterministic discovery and integrity binding only.

## Example

```text
architect.ai4

ai4.proof
  https://www.thesingulant.ai/proof/manifests/architect-ai4.json

ai4.proof.sha256
  4f7d...<64 lowercase hex characters total>...1a92
```

Until these values are actually written to UNS, examples and fixtures MUST be labeled simulated or proposed.
