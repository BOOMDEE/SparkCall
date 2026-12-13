# 本地开发与测试

## 常用命令

```bash
npm ci
npm run check
npm run lint
npm test
npm run build
npm run quality
npm run test:integration
```

`npm run quality` 执行 TypeScript 检查、ESLint、Vitest 和前端生产构建。`npm run test:integration` 使用临时回环 Wrangler 与隔离的本地 D1，要求 Python 3；不会登录 Cloudflare、部署 Worker 或修改远端迁移。

## 集成测试隔离

集成脚本在被忽略的 `.wrangler/` 下生成临时配置和 D1 状态，明确使用 `--local`，并移除继承的 `CLOUDFLARE_*` 凭据。测试使用临时内部认证值，结束时停止进程并清理临时状态。

## 覆盖内容

当前自动化检查覆盖认证与会话、输入校验、联系人与黑名单、临时身份升级、偏好并发版本、私有/公开/撤销/过期记录、登录退出，以及本地 HTTP + D1 集成行为。

## 仍需人工验收

自动化检查不能证明真实麦克风、跨 NAT 音频、所有浏览器和设备组合、扬声器切换、无障碍或生产就绪。发布前应使用至少两个独立登录的浏览器/设备验证接听、拒绝、静音、挂断、重连和多设备行为，并在真实网络分别检查 P2P 与 TURN 路径。

远端迁移、Durable Object 生命周期、Analytics 行为和 Cloudflare 资源权限也需在获授权的环境中单独验证。详见仓库已有的[测试说明](/testing)。
