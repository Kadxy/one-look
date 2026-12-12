<div align="center">

  <h1 align="center">One-Look</h1>

  <p align="center">
    <strong>End-to-End Encrypted & Ephemeral Secret Sharing</strong>
  </p>

  <p align="center">
    English · <a href="README.zh-CN.md">简体中文</a>
  </p>

  <p align="center">
    <a href="https://one-look.kadxy.com">View Demo</a>
    ·
    <a href="https://github.com/Kadxy/one-look/issues">Report Bug</a>
    ·
    <a href="https://github.com/Kadxy/one-look/pulls">Request Feature</a>
  </p>
</div>


## Overview

**One-Look** is a secure, ephemeral secret sharing tool designed for the paranoid.

Unlike other tools, One-Look uses **Client-Side Encryption**. The decryption key is generated in your browser and anchored in the URL fragment (`#`). This means the key **never** hits our servers. We simply store the encrypted blob.

Once a secret is retrieved, it is **atomically deleted** from Redis. One look is truly all you get.

## Features

🔒 **End-to-End Encryption**: AES-256-GCM encryption performed entirely in the browser.

👁️ **Zero-Knowledge**: The server sees nothing but encrypted gibberish.

🔥 **Burn on Read**: Secrets are atomically destroyed (Redis `GETDEL`) upon retrieval.

📁 **File Support**: Securely share text or multi-file bundles (default up to 3 MB, configurable at runtime) encrypted in-flight.

⏱️ **Auto-Expiry**: Configurable TTL (Time To Live) ensures secrets don't rot in the vault.

⚡ **Lightweight & Fast**: Built on Deno 2, Vite, React, and Redis.

🐳 **Self-Hosting Ready**: Prebuilt `linux/amd64` and `linux/arm64` images on GHCR, deployed with a single Compose file, plus `deno compile` single-binary support.

## Deploy Your Own

### Docker Compose (Recommended)

Ships with a bundled Redis — no external services needed. Only `compose.yaml` is required; there is no repository to clone and no image to build.

```bash
mkdir one-look && cd one-look
curl -fsSLO https://raw.githubusercontent.com/Kadxy/one-look/refs/heads/main/compose.yaml
docker compose up -d
```

The app listens on `127.0.0.1:3000`. Put a reverse proxy with TLS in front of it — **HTTPS is required** (encryption uses `window.crypto.subtle`, which browsers only expose in secure contexts). Example with [Caddy](https://caddyserver.com/):

```
your-domain.com {
    reverse_proxy 127.0.0.1:3000
}
```

If you use Nginx instead, set `client_max_body_size 10m;` (encrypted file payloads are ~2x the raw file size; scale accordingly if you raise `MAX_UPLOAD_SIZE_MB`).

To listen on another address/port or change the upload limit, set `PORT` or `MAX_UPLOAD_SIZE_MB` in the shell or in a `.env` file next to `compose.yaml`. For example, `PORT=127.0.0.1:8080` keeps it local on port 8080, while `PORT=3000` listens on all interfaces:

```bash
PORT=127.0.0.1:8080 MAX_UPLOAD_SIZE_MB=10 docker compose up -d
```

Useful commands:

```bash
docker compose ps
docker compose logs -f app
docker compose down
```

#### Upgrading

```bash
docker compose pull
docker compose up -d
```

Compose recreates only the containers whose image or configuration changed. Recreating the Redis container discards all unread secrets; to upgrade only the app and keep them, run `docker compose pull app` instead of `docker compose pull`.

#### Notes

- Redis runs in-memory only (`--save "" --appendonly no`, with `/data` on a `tmpfs`): secrets never touch disk, but unread secrets are lost if Redis restarts. Prefer durability? In `compose.yaml`, change the Redis command to `--appendonly yes` and replace the `tmpfs` entry with a named volume.
- Redis is capped at 256 MB with the `volatile-ttl` policy. Every secret carries a TTL, so the ones closest to expiry are evicted first if the cap is ever hit.
- Redis publishes no ports and is reachable only by the app on the internal Compose network.

### Docker Images

Images are built by GitHub Actions on native amd64 and arm64 runners and published to `ghcr.io/kadxy/one-look`. Every published image is deployed with `compose.yaml` and smoke-tested on both architectures.

| Tag | Source |
| --- | --- |
| `latest` | The latest stable release tag (e.g. `v1.2.3`) |
| `X.Y.Z`, `X.Y` | Release tags such as `v1.2.3` |
| `sha-<commit>` | The commit of a release tag, for example `sha-347c85d` |

`latest` follows the latest stable release tag. To pin a version, set `ONE_LOOK_TAG` in the shell or in `.env`:

```bash
ONE_LOOK_TAG=1.2.3 docker compose up -d
```

To build the image locally:

```bash
git clone https://github.com/Kadxy/one-look.git
cd one-look
docker build -t ghcr.io/kadxy/one-look:local .
ONE_LOOK_TAG=local docker compose up -d
```

### Single Binary (`deno compile`)

You can also compile One-Look into a standalone executable with embedded static assets (still requires a Redis instance via `REDIS_URL`):

```bash
deno install --frozen
deno task compile
REDIS_URL="redis://127.0.0.1:6379" ./build/one-look
```

### Environment Variables

Compose variables, set in the shell or in a `.env` file next to `compose.yaml`:

| Variable | Description | Default |
| :--- | :--- | :--- |
| `PORT` | Host address and port for the app | `127.0.0.1:3000` |
| `ONE_LOOK_TAG` | Image tag of `ghcr.io/kadxy/one-look` | `latest` |
| `MAX_UPLOAD_SIZE_MB` | Maximum upload file size in MB (runtime) | `3` |

Application variables:

| Variable | Description | Required |
| :--- | :--- | :--- |
| `REDIS_URL` | Connection string for your Redis instance (e.g., `redis://:password@host:port`); Compose sets it to `redis://redis:6379` | **Yes** |
| `MAX_UPLOAD_SIZE_MB` | Maximum upload file size in MB (default: `3`), applied at runtime (legacy `NEXT_PUBLIC_MAX_UPLOAD_SIZE_MB` is also accepted as a fallback) | No |
| `PORT` | Port the Deno server listens on inside the container/process (default: `3000`) | No |
| `HOSTNAME` | Bind address for the Deno server (default: `0.0.0.0`) | No |

## Development

Requires [Deno 2](https://deno.com/) (`2.9.9`) and a running Redis instance.

1. **Clone the repository**

    ```bash
    git clone https://github.com/Kadxy/one-look.git
    cd one-look
    ```

2. **Install dependencies**

    ```bash
    deno install --frozen
    deno install --frozen --config server/deno.json
    ```

3. **Run development servers** (in two terminals)

    ```bash
    # Terminal 1: Deno API server on :3002
    REDIS_URL="redis://127.0.0.1:6379" deno task dev:api

    # Terminal 2: Vite frontend dev server on :3000 (proxies /api/* to :3002)
    deno task dev:web
    ```

4. **Check, lint, test, and build**

    ```bash
    deno task check
    deno task lint
    deno task test
    deno task build
    ```

## Security Architecture

1. **Key Generation**: A random AES-256 key is generated via `window.crypto.subtle`.
2. **Encryption**: The payload (text or file) is encrypted locally using the key and a random IV.
3. **Storage**: The encrypted data and IV are sent to the server. The key **stays** on the client.
4. **Link Creation**: The server returns an ID. The client constructs the link: `https://.../s/[ID]#[KEY]`.
5. **Retrieval**:
      * Browser requests `ID` from server.
      * Server returns encrypted data + IV and **deletes** the record atomically via Redis `GETDEL`.
      * Browser extracts `KEY` from URL hash and decrypts the data locally.

## License

MIT
