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

  [![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FKadxy%2Fone-look&env=REDIS_URL&project-name=one-look&repository-name=one-look)
</div>


## Overview

**One-Look** is a secure, ephemeral secret sharing tool designed for the paranoid.

Unlike other tools, One-Look uses **Client-Side Encryption**. The decryption key is generated in your browser and anchored in the URL fragment (`#`). This means the key **never** hits our servers. We simply store the encrypted blob.

Once a secret is retrieved, it is **atomically deleted** from the database. One look is truly all you get.

## Features

🔒 **End-to-End Encryption**: AES-256-GCM encryption performed entirely in the browser.

👁️ **Zero-Knowledge**: The server sees nothing but encrypted gibberish.

🔥 **Burn on Read**: Secrets are atomically destroyed (Redis `GETDEL`) upon retrieval.

📁 **File Support**: Securely share text or files (default up to 3MB, configurable) encrypted in-flight.

⏱️ **Auto-Expiry**: Configurable TTL (Time To Live) ensures secrets don't rot in the vault.

⚡ **Lightning Fast**: Built on Next.js 16 (App Router) and Redis.

🐳 **Self-Hosting Ready**: Prebuilt `linux/amd64` and `linux/arm64` images on GHCR, deployed with a single Compose file.

## Deploy Your Own

### Option 1: Docker Compose (self-hosted, recommended)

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

If you use Nginx instead, set `client_max_body_size 10m;` (encrypted file payloads are ~2x the raw file size).

To listen on another address or port, set `PORT` in the shell or in a `.env` file next to `compose.yaml`. For example, `PORT=127.0.0.1:8080` keeps it local on port 8080, while `PORT=3000` listens on all interfaces:

```bash
PORT=127.0.0.1:8080 docker compose up -d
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

The prebuilt images use the default 3 MB upload limit, because `NEXT_PUBLIC_MAX_UPLOAD_SIZE_MB` is baked in at **build time**. To change it, build the image yourself and point Compose at it:

```bash
git clone https://github.com/Kadxy/one-look.git
cd one-look
docker build --build-arg NEXT_PUBLIC_MAX_UPLOAD_SIZE_MB=10 -t ghcr.io/kadxy/one-look:local .
ONE_LOOK_TAG=local docker compose up -d
```

### Option 2: Vercel

You can deploy your own instance of One-Look in seconds. You only need a Redis instance (e.g., from [Upstash](https://upstash.com/)).

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FKadxy%2Fone-look&env=REDIS_URL&project-name=one-look&repository-name=one-look)

### Environment Variables

Compose variables, set in the shell or in a `.env` file next to `compose.yaml`:

| Variable | Description | Default |
| :--- | :--- | :--- |
| `PORT` | Host address and port for the app | `127.0.0.1:3000` |
| `ONE_LOOK_TAG` | Image tag of `ghcr.io/kadxy/one-look` | `latest` |

Application variables:

| Variable | Description | Required |
| :--- | :--- | :--- |
| `REDIS_URL` | Connection string for your Redis instance (e.g., `redis://:password@host:port`); Compose sets it to `redis://redis:6379` | **Yes** |
| `NEXT_PUBLIC_MAX_UPLOAD_SIZE_MB` | Maximum upload file size in MB (default: `3`), applied at build time | No |

## Development

1. **Clone the repository**

    ```bash
    git clone https://github.com/Kadxy/one-look.git
    cd one-look
    ```

2. **Install dependencies**

    ```bash
    bun install
    ```

3. **Set up environment**

    ```bash
    cp .env.example .env
    ```

4. **Run development server**

    ```bash
    bun dev
    ```

## Security Architecture

1.  **Key Generation**: A random AES-256 key is generated via `window.crypto.subtle`.
2.  **Encryption**: The payload (text or file) is encrypted locally using the key and a random IV.
3.  **Storage**: The encrypted data and IV are sent to the server. The key **stays** on the client.
4.  **Link Creation**: The server returns an ID. The client constructs the link: `https://.../s/[ID]#[KEY]`.
5.  **Retrieval**:
      * Browser requests `ID` from server.
      * Server returns encrypted data + IV and **deletes** the record.
      * Browser extracts `KEY` from URL hash and decrypts the data locally.

## License

MIT
