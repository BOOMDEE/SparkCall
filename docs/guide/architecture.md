# 架构与数据边界

## 请求与媒体路径

浏览器通过同源 REST API 登录、管理账户并提交呼叫请求。Worker 校验会话、号码、黑名单和参与者后，才访问 Durable Objects。信令 WebSocket 在呼叫双方之间传递 SDP、ICE candidate 和状态；WebRTC 音频在浏览器之间点对点传输，必要时使用 Cloudflare Realtime TURN。

```text
呼叫方浏览器 ──认证 REST 请求──> Cloudflare Worker ──> Durable Object 信令
      │                                             <── 被叫浏览器 WebSocket
      └──────────── WebRTC 音频（P2P 或 TURN）──────────────┘
```

音频不会经过 Durable Objects，也不会由应用录制。

## 组件职责

- `apps/web/`：React、TypeScript、Vite 单页应用，包含英文和简体中文界面。
- `workers/api/`：Cloudflare Worker REST API、认证、TURN 凭据签发和 Durable Object 类。
- D1：账号、会话、联系人、黑名单、通话元数据、记录、偏好、配置覆盖、用量快照和管理员审计数据。
- Durable Objects：信令、Presence、在线呼入邀请和短时重连状态。
- Worker Assets：提供 `apps/web/dist/` 静态资源。

## 权限与隐私边界

密码以版本化 PBKDF2-SHA-256 哈希保存；会话使用 HttpOnly、Secure、SameSite cookie。API 校验 Origin、输入长度和格式，并使用参数化 SQL。公开通话记录只展示允许公开的字段，且默认不公开。

TURN 分析 token、TURN API token 和内部信令 token 只应作为 Cloudflare Worker Secrets 保存，不能进入前端 bundle、静态资源或 Git。

> 根目录已有更完整的[架构说明](/architecture)，本页是面向使用者的摘要。
