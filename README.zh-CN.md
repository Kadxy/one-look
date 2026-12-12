<div align="center">

  <h1 align="center">One-Look</h1>

  <p align="center">
    <strong>端到端加密、阅后即焚的秘密分享工具</strong>
  </p>

  <p align="center">
    <a href="README.md">English</a> · 简体中文
  </p>

  <p align="center">
    <a href="https://one-look.kadxy.com">在线演示</a>
    ·
    <a href="https://github.com/Kadxy/one-look/issues">报告问题</a>
    ·
    <a href="https://github.com/Kadxy/one-look/pulls">功能建议</a>
  </p>
</div>


## 简介

**One-Look** 是一个为"偏执狂"设计的安全、临时的秘密分享工具。

与其他工具不同，One-Look 采用**客户端加密**。解密密钥在你的浏览器中生成，并放在 URL 的 fragment（`#` 之后的部分）里。这意味着密钥**永远不会**到达我们的服务器，服务器只保存加密后的数据。

秘密一旦被读取，就会从 Redis 中被**原子性地删除**。真正做到只看一眼。

## 特性

🔒 **端到端加密**：AES-256-GCM 加密完全在浏览器中完成。

👁️ **零知识**：服务器看到的只有加密后的乱码。

🔥 **阅后即焚**：秘密在被读取时原子性销毁（Redis `GETDEL`）。

📁 **支持文件**：可以安全地分享文本或多文件包（默认最大 3 MB，运行时可配置），传输全程加密。

⏱️ **自动过期**：可配置的 TTL（存活时间），秘密不会在库里一直躺着。

⚡ **轻量极速**：基于 Deno 2、Vite、React 与 Redis 构建。

🐳 **开箱即用的自托管**：在 GHCR 提供预构建的 `linux/amd64` 与 `linux/arm64` 镜像，一个 Compose 文件即可部署，也支持通过 `deno compile` 编译为单文件可执行程序。

## 自行部署

### Docker Compose（推荐）

自带 Redis，不依赖任何外部服务。只需要 `compose.yaml` 这一个文件：不用克隆仓库，也不用构建镜像。

```bash
mkdir one-look && cd one-look
curl -fsSLO https://raw.githubusercontent.com/Kadxy/one-look/refs/heads/main/compose.yaml
docker compose up -d
```

应用监听在 `127.0.0.1:3000`。请在前面放一个带 TLS 的反向代理——**必须使用 HTTPS**（加密依赖 `window.crypto.subtle`，浏览器只在安全上下文中提供它）。以 [Caddy](https://caddyserver.com/) 为例：

```
your-domain.com {
    reverse_proxy 127.0.0.1:3000
}
```

如果使用 Nginx，请设置 `client_max_body_size 10m;`（加密后的文件数据大约是原文件的 2 倍；如果调高了 `MAX_UPLOAD_SIZE_MB`，请相应调大该值）。

如需监听其他地址/端口或修改上传上限，可以在 shell 中或 `compose.yaml` 同目录的 `.env` 文件里设置 `PORT` 和 `MAX_UPLOAD_SIZE_MB`。例如 `PORT=127.0.0.1:8080` 表示仍只监听本机、端口改为 8080；`PORT=3000` 则监听所有网卡：

```bash
PORT=127.0.0.1:8080 MAX_UPLOAD_SIZE_MB=10 docker compose up -d
```

常用命令：

```bash
docker compose ps
docker compose logs -f app
docker compose down
```

#### 升级

```bash
docker compose pull
docker compose up -d
```

Compose 只会重建镜像或配置发生变化的容器。重建 Redis 容器会清空所有未读的秘密；如果只想升级应用并保留它们，请用 `docker compose pull app` 代替 `docker compose pull`。

#### 说明

- Redis 只在内存中运行（`--save "" --appendonly no`，且 `/data` 挂载为 `tmpfs`）：秘密永远不会落盘，但 Redis 重启后未读的秘密会丢失。如果更看重持久化，可以在 `compose.yaml` 中把 Redis 命令改为 `--appendonly yes`，并把 `tmpfs` 换成一个命名卷。
- Redis 内存上限为 256 MB，使用 `volatile-ttl` 淘汰策略。每个秘密都带有 TTL，一旦触及上限，最先被淘汰的是最接近过期的那些。
- Redis 不对外发布任何端口，只能在 Compose 内部网络中被应用访问。

### Docker 镜像

镜像由 GitHub Actions 在原生 amd64 和 arm64 runner 上构建，并发布到 `ghcr.io/kadxy/one-look`。每个发布的镜像都会在两种架构上用 `compose.yaml` 实际部署并做冒烟测试。

| 标签 | 来源 |
| --- | --- |
| `latest` | 最新的稳定发布标签（例如 `v1.2.3`） |
| `X.Y.Z`、`X.Y` | 形如 `v1.2.3` 的发布标签 |
| `sha-<commit>` | 对应发布标签的提交，例如 `sha-347c85d` |

`latest` 会跟随最新的稳定发布标签更新。如需固定版本，可以在 shell 或 `.env` 中设置 `ONE_LOOK_TAG`：

```bash
ONE_LOOK_TAG=1.2.3 docker compose up -d
```

如需改用本地构建的镜像：

```bash
git clone https://github.com/Kadxy/one-look.git
cd one-look
docker build -t ghcr.io/kadxy/one-look:local .
ONE_LOOK_TAG=local docker compose up -d
```

### 单文件可执行程序（`deno compile`）

也可以将前端静态资源打包进单个可执行文件（运行时仍需通过 `REDIS_URL` 连接 Redis）：

```bash
deno install --frozen
deno task compile
REDIS_URL="redis://127.0.0.1:6379" ./build/one-look
```

### 环境变量

Compose 变量，可以在 shell 中设置，也可以写在 `compose.yaml` 同目录的 `.env` 文件里：

| 变量 | 说明 | 默认值 |
| :--- | :--- | :--- |
| `PORT` | 应用在宿主机上监听的地址和端口 | `127.0.0.1:3000` |
| `ONE_LOOK_TAG` | `ghcr.io/kadxy/one-look` 的镜像标签 | `latest` |
| `MAX_UPLOAD_SIZE_MB` | 上传文件的最大大小，单位 MB（运行时生效） | `3` |

应用变量：

| 变量 | 说明 | 必填 |
| :--- | :--- | :--- |
| `REDIS_URL` | Redis 实例的连接地址（例如 `redis://:password@host:port`）；Compose 中已设为 `redis://redis:6379` | **是** |
| `MAX_UPLOAD_SIZE_MB` | 上传文件的最大大小，单位 MB（默认 `3`），运行时生效（兼容旧变量名 `NEXT_PUBLIC_MAX_UPLOAD_SIZE_MB`） | 否 |
| `PORT` | Deno 服务在容器/进程内监听的端口（默认 `3000`） | 否 |
| `HOSTNAME` | Deno 服务绑定的地址（默认 `0.0.0.0`） | 否 |

## 本地开发

需要安装 [Deno 2](https://deno.com/)（`2.9.9`）并准备一个运行中的 Redis 实例。

1. **克隆仓库**

    ```bash
    git clone https://github.com/Kadxy/one-look.git
    cd one-look
    ```

2. **安装依赖**

    ```bash
    deno install --frozen
    deno install --frozen --config server/deno.json
    ```

3. **启动开发服务器**（两个终端分别运行）

    ```bash
    # 终端 1：Deno API 服务（监听 3002）
    REDIS_URL="redis://127.0.0.1:6379" deno task dev:api

    # 终端 2：Vite 前端开发服务（监听 3000，自动代理 /api/* 到 3002）
    deno task dev:web
    ```

4. **类型检查、代码检查、测试与构建**

    ```bash
    deno task check
    deno task lint
    deno task test
    deno task build
    ```

## 安全架构

1. **生成密钥**：通过 `window.crypto.subtle` 生成随机的 AES-256 密钥。
2. **加密**：使用该密钥和随机 IV 在本地加密内容（文本或文件）。
3. **存储**：加密后的数据和 IV 被发送到服务器，密钥**始终留在**客户端。
4. **生成链接**：服务器返回一个 ID，客户端拼出链接：`https://.../s/[ID]#[KEY]`。
5. **读取**：
      * 浏览器向服务器请求 `ID` 对应的数据。
      * 服务器通过 Redis `GETDEL` 原子性地返回加密数据和 IV 并**删除**该记录。
      * 浏览器从 URL hash 中取出 `KEY`，在本地解密数据。

## 许可证

MIT
