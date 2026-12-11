# SparkCall

## 星火通话，浏览器里的自托管语音通话

SparkCall 是一个早期、可自行部署的浏览器语音通话应用。它使用 WebRTC 传输音频，用 Cloudflare Worker 提供 API 和静态资源，并在需要时通过 Cloudflare Realtime TURN 中继。项目当前为 `0.1.0` 开发版本，公开站点是预览环境，不提供生产 SLA。

<div class="vp-hero-actions">
  <a class="vp-hero-action primary" href="https://call.boomdee.dpdns.org/">打开公开预览</a>
  <a class="vp-hero-action" href="/guide/quick-start">开始阅读</a>
</div>

<div class="features">
  <div class="feature"><h3>浏览器通话</h3><p>登录后通过用户名或 SparkCall 号码呼叫，支持麦克风与设备偏好。</p></div>
  <div class="feature"><h3>隐私优先</h3><p>通话记录默认私有；应用不录制通话音频，公开记录需要明确发布。</p></div>
  <div class="feature"><h3>可自行部署</h3><p>前端、Worker、D1 和 Durable Objects 的部署边界都在仓库中明确记录。</p></div>
</div>

## 文档入口

- [快速开始](/guide/quick-start)：安装依赖、运行本地 Worker 和打开开发站点。
- [功能与使用](/guide/features)：账号、呼叫、连接偏好、记录和管理员能力。
- [架构与数据边界](/guide/architecture)：请求路径、D1、Durable Objects 和 TURN 的职责。
- [配置与密钥](/guide/configuration)：公开配置、Worker variables 与 Worker Secrets 的区别。
- [本地开发与测试](/guide/development)：质量检查、隔离集成测试和人工验收边界。
- [部署说明](/deployment)：现有 SparkCall 应用 Worker 的授权发布流程。

## 项目事实

| 项目 | 当前值 |
| --- | --- |
| 前端 | React、TypeScript、Vite SPA，支持英文与简体中文 |
| 后端 | Cloudflare Worker REST API、Durable Objects |
| 数据 | Cloudflare D1 保存账号、联系人、通话元数据、偏好和审计数据 |
| 音频 | WebRTC 点对点；网络受限时使用 Cloudflare Realtime TURN |
| 运行要求 | Node.js 22+；集成测试另需 Python 3 |
| 许可证 | Apache License 2.0 |

> 真实跨 NAT 音频、不同设备兼容性、无障碍和生产安全性仍需在授权环境中人工验收。本文档只描述仓库已经实现或明确记录的能力。

## 相关链接

- [GitHub 仓库](https://github.com/BOOMDEE/SparkCall)
- [问题反馈与贡献指南](https://github.com/BOOMDEE/SparkCall/blob/Main/CONTRIBUTING.md)
- [安全报告说明](https://github.com/BOOMDEE/SparkCall/blob/Main/SECURITY.md)

<style>
.vp-hero-actions { display: flex; gap: 12px; flex-wrap: wrap; margin: 28px 0 40px; }
.vp-hero-action { border: 1px solid var(--vp-c-divider); border-radius: 24px; padding: 10px 18px; color: var(--vp-c-brand-1); font-weight: 600; text-decoration: none; }
.vp-hero-action.primary { background: var(--vp-c-brand-1); border-color: var(--vp-c-brand-1); color: white; }
.features { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; margin: 24px 0 36px; }
.feature { border: 1px solid var(--vp-c-divider); border-radius: 12px; padding: 18px; background: var(--vp-c-bg-soft); }
.feature h3 { margin-top: 0; }
@media (max-width: 700px) { .features { grid-template-columns: 1fr; } }
</style>
