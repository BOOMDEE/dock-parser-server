# Security model

## Trust boundary

This MVP is intended for one owner on one machine. It is not a shared parsing service and has no user accounts or tenant separation. The Docker Compose port is published only on `127.0.0.1`. The server rejects unknown Host headers and, when an Origin header is present, rejects it unless that exact origin is listed in `PARSER_ALLOWED_ORIGINS`.

## Source access and SSRF

The MCP tool accepts a relative Dock path, not a URL. The server constructs its source URL from the administrator-configured `DOCK_ORIGIN`, requires a valid HTTPS origin (loopback HTTP is allowed for tests), disables redirects, and refuses traversal segments, backslashes, control characters, `.password` markers and directory paths. It does not receive R2 credentials or connect to arbitrary URL hosts.

`DOCK_ORIGIN` is trusted operator configuration. Do not point it at an untrusted host. If you operate a fork or private Dock site, verify that its raw-file endpoint enforces its own access rules; this MVP only supports publicly readable files.

## Credentials and remote access

The Compose setup requires `PARSER_BEARER_TOKEN` with at least 32 characters. It is sent only by the MCP client and must not be checked into Git or shared in screenshots/issues. The server compares it before accepting MCP POST requests. If the service is bound outside loopback, startup fails unless a token is configured.

The service itself speaks HTTP. Do not publish it directly to the internet. Remote access requires an HTTPS reverse proxy, a strong token, firewall restrictions, a strict Host allowlist and explicit Origin allowlist. A shared public parser endpoint would require user identity, per-user quotas, job isolation and audit controls that are not part of this version.

## File lifecycle and resource limits

The server streams the source to a unique temporary file in `/tmp`, checks the exact byte count, invokes Poppler without a shell, caps output, and removes the work directory in a `finally` cleanup path. The Compose example uses a read-only root filesystem, `no-new-privileges`, a 2 GiB temporary filesystem, one concurrent parse, 4 GiB memory and 2 CPUs. These are example guardrails, not isolation from every parser vulnerability or denial-of-service condition.

Do not parse untrusted files on a machine with unrelated sensitive workloads unless you have reviewed container isolation, backups, monitoring and resource budgets. Keep Docker and Poppler patched. The Docker image installs Poppler from Debian; Poppler has its own GPL-family license and notices, separate from this repository's MIT-licensed application code.
