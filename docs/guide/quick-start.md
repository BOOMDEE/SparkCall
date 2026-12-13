# 快速开始

## 环境要求

- Node.js 22 或更高版本
- npm
- Python 3（仅运行集成测试需要）
- 允许麦克风的现代浏览器（人工验证真实通话需要）

单元测试和隔离的本地 D1 测试不需要 Cloudflare 凭据。

## 安装与本地 Worker

在仓库根目录执行：

```bash
npm ci
cp .dev.vars.example .dev.vars
```

为本地开发生成并写入 `.dev.vars` 的本地值；不要提交该文件。至少按仓库示例配置 `INTERNAL_SIGNALING_TOKEN` 和 `SPARKCALL_WEBHOOK_ENCRYPTION_KEY`，然后运行：

```bash
openssl rand -hex 32
openssl rand -base64 32
CI=1 npm run db:migrate:local
npm run build
npm run dev:worker
```

打开 `http://localhost:8787`。Wrangler 会提供前端构建产物和 Worker API。

## Vite 热更新

如需前端热更新，在 `.dev.vars` 中设置：

```dotenv
ALLOWED_ORIGIN=http://localhost:5173
```

另开终端运行：

```bash
npm run dev:web
```

然后访问 Vite 开发地址。具体的同源、Origin 和 Worker 配置仍以根目录 `wrangler.jsonc` 和 `.dev.vars.example` 为准。

## 第一次体验

1. 打开本地站点，在首页创建临时账号，或注册用户名/密码账号。
2. 临时账号默认 24 小时过期，可从设置升级为永久账号。
3. 在拨号台输入 SparkCall 用户名或号码，或打开 `/makecall/<username>`。
4. 授予浏览器麦克风权限；在通话设置中选择 `Auto`、`P2P-only` 或 `TURN-only`。
5. 使用“通话记录”创建私有摘要；只有明确发布后才会生成可分享的公开页面。

临时账号、号码、黑名单、来电偏好和现有的服务端限流会继续参与呼叫检查；项目没有匿名呼叫或公开用户名查询 API。

## 停止与清理

按 `Ctrl+C` 停止 Wrangler。`.dev.vars`、`.env` 和本地 `.wrangler/` 状态不应提交；它们已被仓库忽略或由本地工具生成。
