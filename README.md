# Dock Parser Server

Dock Parser Server 是 Dock Files 的可选、自托管 PDF 文本解析端点。它运行在用户自己的机器上，作为一个**独立 MCP server**，不代理或替换公开的 Dock MCP。

> **状态：公开 MVP 草案，尚未连接生产服务。** Dock 网站的个人服务器设置 UI 尚未发布；本仓库当前提供的是独立本地 MCP endpoint。配置上限不是已验证的文件大小承诺，真实大文件矩阵仍需在目标机器上测试。

## 当前规范服务与项目边界

本仓库是目前规范的自托管本地 HTTP MCP 服务实现，供用户在同机 MCP 客户端中显式调用；它只读取 Dock 上的公开 PDF，不替代 Dock 主 MCP，也未接入 Dock 生产账号、远端任务 API 或节点配对。

[`BOOMDEE/dock-remote-parser`](https://github.com/BOOMDEE/dock-remote-parser) 是独立的离线 Python PDF CLI 原型，不是本服务的部署包或远端节点。两者保持独立，避免将需要访问 Dock 的网络服务与 `network_mode: none` 的本地 CLI 合并成一个容器或信任边界。未来的账号/节点配对、私有队列和 R2 短时授权仍处于 [Dock 远端解析专题](https://github.com/BOOMDEE/Dock/pull/1) 的设计阶段。

## 为什么拆成独立服务器

Cloudflare Worker isolate 有 128 MiB 内存限制。Dock 的 PDF.js 5.4.394 Range 解析路径曾在一个真实 212,347,296-byte PDF 上失败，因为 `ChunkedStream` 仍会按源文件总长度分配 `Uint8Array`。扩展 Worker 数量并不会消除单个 isolate 的内存上限。

这个服务把源文件流式写入本机临时盘，再用 Poppler `pdftotext` 做 PDF 文本提取。Dock MCP 的远端 API 保持不变；用户可以在 MCP 客户端中单独添加本机 endpoint，只在需要更大 PDF 时调用 `read_large_pdf`。

## 目前包含的能力

- MCP Streamable HTTP endpoint：`http://127.0.0.1:8788/mcp`
- 健康与能力探测：`http://127.0.0.1:8788/healthz`
- 只读工具：`read_large_pdf(path)`，仅处理 Dock 上的公开 PDF 文件
- 仅允许从固定的 `DOCK_ORIGIN` 拉取；调用者只能提供相对路径，不接受任意 URL
- 下载前检查文件大小与强 ETag；下载时带 `If-Match`，并核对内容长度
- 解析结果最多 128 KiB；解析完成或失败后删除临时文件
- 默认单并发、loopback 发布端口、请求体上限、下载/解析超时和容器资源限制

当前不提供 OCR、Office 文档、上传/写入、公开服务目录、用户账户、多租户共享、持久化任务队列或 Dock 网站设置 UI。扫描件、加密 PDF、损坏或 Poppler 不支持的 PDF 可能无法提取文本。

## Docker Compose 安装

需要 Docker Engine 和 Docker Compose v2。服务默认只发布到本机回环地址，不向局域网或公网开放。

```sh
git clone https://github.com/BOOMDEE/dock-parser-server.git
cd dock-parser-server
cp .env.example .env
```

生成一个至少 32 字符的随机 Bearer token，并写入 `.env` 的 `PARSER_BEARER_TOKEN`：

```sh
openssl rand -hex 32
```

启动与验证：

```sh
docker compose up -d --build
curl http://127.0.0.1:8788/healthz
docker compose logs --tail=50 dock-parser-server
```

`/healthz` 会返回协议版本、能力和当前配置的输入/输出上限；它不会验证某个具体 PDF 一定能被解析。停止服务：

```sh
docker compose down
```

完整变量、资源配置和安全说明见 [`docs/install.md`](docs/install.md)、[`docs/limits.md`](docs/limits.md) 与 [`docs/security.md`](docs/security.md)。

## 在 MCP 客户端连接

在与 Docker 服务运行于**同一台机器**的 MCP 客户端中，添加一个 Streamable HTTP server：

```json
{
  "mcpServers": {
    "dock-large-pdf": {
      "url": "http://127.0.0.1:8788/mcp",
      "headers": {
        "Authorization": "Bearer <.env 中的 PARSER_BEARER_TOKEN>"
      }
    }
  }
}
```

客户端字段名因产品而异；保留本机 URL 和 Authorization header 的语义即可。将 `https://dock.boomdee.dpdns.org/mcp` 与这个本地 MCP endpoint 作为**两个独立连接**：现有公开 Dock MCP 保持原样，本地 endpoint 只在用户明确调用 `read_large_pdf` 时工作。路径使用相对 Dock 公开文件路径，例如 `manuals/example.pdf`。

如果 MCP 客户端不运行在这台机器上，它无法访问 `127.0.0.1`。本仓库当前不提供公网托管，也不建议把个人解析服务器作为任何公共 MCP 的共享后端。

## 安全与隐私

服务器不接收 R2 访问凭据，也不接受 MCP 调用方提供的 URL。它只会请求管理员配置的 Dock origin 和已校验的相对文件路径。文件内容会下载到容器 `/tmp` 临时目录；Compose 将该目录配置为 2 GiB tmpfs，单任务完成/失败后会删除工作目录。服务日志不记录文件正文、Bearer token 或请求路径。

Docker 默认把宿主机端口绑定到 `127.0.0.1`。容器内部使用 `0.0.0.0` 监听，因此 `.env` 中必须配置随机 `PARSER_BEARER_TOKEN`。若修改 Compose 将服务暴露到其他主机，必须自行配置 HTTPS 反向代理、正确的 `PARSER_TRUSTED_HOSTS`、严格的 Origin allowlist 和防火墙；不要把明文 HTTP 或长期共享 token 直接暴露到公网。

## 限制与验证状态

`PARSER_MAX_SOURCE_BYTES=536870912` 是默认**输入准入上限**，不是支持承诺；CPU、RAM、tmpfs 空间、超时和 PDF 内容都会影响结果。返回正文仍限制为 128 KiB。当前自动测试包括 MCP/HTTP 合约、访问控制、路径校验、固定 Dock origin、ETag/字节数校验及一个生成的小 PDF Poppler smoke test。另有一次本地 Poppler 检查对 212,347,296-byte 样本提取了受限的前 128 KiB，约 0.6 秒后因输出上限提前结束；这不是服务器 HTTP/ETag 全链路或整份文件解析验证。真实 500 MiB PDF 和并发容量矩阵仍未验证。

更详细的已知边界见 [`docs/limits.md`](docs/limits.md)。发现代码问题请通过 GitHub Issues 反馈，并附上脱敏后的 parser 版本、配置上限、文件大小、耗时和错误码，不要公开上传私有文档或 token。
