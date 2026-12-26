# Install and configure

This service is an optional local MCP endpoint. Docker publishes it only on `127.0.0.1` by default, and the MCP client must run on the same computer.

## Requirements

- Docker Engine with Compose v2
- A host with enough RAM and free temporary storage for the PDF and Poppler process
- An MCP client that can connect to a Streamable HTTP endpoint and send an Authorization header

## Setup

```sh
git clone https://github.com/BOOMDEE/dock-parser-server.git
cd dock-parser-server
cp .env.example .env
openssl rand -hex 32
```

Copy the generated random value to `PARSER_BEARER_TOKEN` in `.env`. Keep `.env` out of Git and do not paste the token into a public issue. Start the service:

```sh
docker compose up -d --build
curl http://127.0.0.1:8788/healthz
```

The health response includes `capabilities`, `maxSourceBytes`, `maxOutputBytes`, and `maxConcurrentParses`. These report configured limits, not a compatibility guarantee for every PDF. See [limits and verification](./limits.md).

## Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `PARSER_PORT` | `8788` | Host and container port for the local endpoint. |
| `PARSER_BEARER_TOKEN` | empty | Required by the Compose setup; at least 32 characters. |
| `DOCK_ORIGIN` | `https://dock.boomdee.dpdns.org` | The one allowed Dock origin to read from. It must be an HTTPS origin, or loopback HTTP for local tests. |
| `PARSER_MAX_SOURCE_BYTES` | `536870912` | Input admission cap in bytes; not a tested file-size guarantee. |
| `PARSER_MAX_OUTPUT_BYTES` | `131072` | Maximum returned text bytes; cannot exceed 128 KiB. |
| `PARSER_MAX_CONCURRENT` | `1` | Maximum simultaneous PDF parses. |
| `PARSER_DOWNLOAD_TIMEOUT_MS` | `180000` | Upper bound for each Dock metadata/download request. |
| `PARSER_PARSE_TIMEOUT_MS` | `180000` | Maximum time allowed for one `pdftotext` process. |
| `PARSER_ALLOWED_ORIGINS` | empty | Exact browser origins allowed to call `/mcp`; native clients normally send no Origin. |
| `PARSER_TRUSTED_HOSTS` | loopback hostnames on port `8788` | Exact Host header allowlist; update it if changing the port or proxy hostname. |
| `PARSER_CONTAINER_MEMORY_LIMIT` | `4g` | Compose memory cap. |
| `PARSER_CONTAINER_CPUS` | `2.0` | Compose CPU cap. |

For a non-default port, update both `PARSER_PORT` and the port suffixes in `PARSER_TRUSTED_HOSTS`. The Compose host binding remains loopback-only. The `/tmp` tmpfs size is 2 GiB; do not raise the file input cap beyond available tmpfs and host memory without capacity testing.

## Connect the MCP client

Add an HTTP MCP server using the local URL and token from `.env`:

```json
{
  "url": "http://127.0.0.1:8788/mcp",
  "headers": {
    "Authorization": "Bearer <PARSER_BEARER_TOKEN>"
  }
}
```

The server exposes the unique tool name `read_large_pdf`. Keep the existing public Dock MCP as a separate connection. The Dock website's personal-server settings page is not part of this MVP, and the public Dock MCP does not proxy to this server.

## Stop, update, remove

```sh
docker compose down
git pull
docker compose up -d --build
```

Compose keeps no persistent parse queue or stored result. Files are temporary and removed after each parse. `docker compose down` removes the container but not the built image; use `docker image prune` only if you want to remove unused images.

## Remote exposure

Remote hosting is outside the default setup. If you change the published bind address, use HTTPS at a reverse proxy, set a long random token, configure exact `PARSER_TRUSTED_HOSTS` and `PARSER_ALLOWED_ORIGINS`, restrict firewall access, and test the proxy's Host/Origin behavior. Do not expose unauthenticated HTTP or share one server token broadly.
