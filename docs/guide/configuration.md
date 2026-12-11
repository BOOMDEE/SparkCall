# 配置与密钥

## 配置分层

根目录 `configuration.yaml` 只保存公开、非秘密默认值。管理员可以把经过校验的动态覆盖保存到 D1，Worker 会把覆盖与默认值合并。不要在 YAML 中放密码、API token、账号凭据或其他秘密。

本地 `.dev.vars` 只供 Wrangler 开发使用；生产凭据应放在 Cloudflare Worker Secrets。Wrangler 不会上传 `.env` 或 `.dev.vars`。

## Worker Secrets

| 名称 | 用途 |
| --- | --- |
| `INTERNAL_SIGNALING_TOKEN` | Worker 与 Durable Object 间的内部认证 |
| `TURN_KEY_ID` | Cloudflare Realtime TURN key 标识 |
| `TURN_API_TOKEN` | 服务端签发短期 TURN 凭据 |
| `TURN_ANALYTICS_API_TOKEN` | Realtime TURN GraphQL 用量查询；只需 Account Analytics Read |
| `SPARKCALL_WEBHOOK_ENCRYPTION_KEY` | 加密保存来电 Webhook URL 的 32-byte AES-GCM 密钥 |

这些值不能公开、打印或打包进浏览器。

## Worker variables

常用非秘密变量包括：

- `ADMIN_USER_IDS`：允许管理站点的 SparkCall 内部 user ID，逗号分隔；不是共享密码。
- `CLOUDFLARE_ACCOUNT_ID`：Analytics 查询使用的 Cloudflare 账号。
- `ALLOWED_ORIGIN`：浏览器 Origin 与 CSRF 边界。
- `SESSION_TTL_SECONDS`、`TEMP_SESSION_TTL_SECONDS`：会话生命周期。
- `TURN_CREDENTIAL_TTL_SECONDS`：TURN 凭据请求的生命周期。
- `TURN_MONTHLY_QUOTA_BYTES`：展示回退值，不执行通话限制。
- `TURN_PLATFORM_MONTHLY_LIMIT_BYTES`：部署级 TURN egress 限额；当前应用配置为每 UTC 月 800 GB（十进制）。

## 限额语义

`monthlyUserQuotaBytes`、`monthlyTurnQuotaBytes` 和临时账号 `monthlyAggregateBudgetBytes` 仅用于展示，不会阻止通话。月度 TURN 限额基于采样的 egress 估算，可能延迟或超额；达到阈值时只影响新的 TURN 凭据分配，P2P 不计入，现有通话继续。
