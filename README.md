# 个人收款授权服务

低频人工核款的 QQ 授权站。买家按固定金额向微信个人收款码转账并填写备注码；只有管理员人工核对到账记录后，系统才写入授权。

实现以 [最终系统设计](docs/2026-08-25_最终系统设计.md) 为唯一口径。历史文档中已废弃的多商户、卡密、开放 API、金额尾差和外部履约不在本项目待办范围内。

## 功能待办

| To-do | 当前进度 |
| --- | --- |
| - [x] Worker、D1、KV 与有界 Cron 基础设施 | 已有 Worker API、D1 迁移、KV 限流和每次最多处理 20 条的审核超时任务。 |
| - [x] 下单与支付指令 | 已实现 QQ 校验、固定金额、唯一备注码、二维码快照和同 QQ 未完成订单复用。 |
| - [x] 订单状态与买家轮询 | 已实现付款申报、惰性过期、`REVIEW_REQUIRED` 和终态停止的 15 秒轮询。 |
| - [x] 管理员核款 | 已实现管理员会话、待审列表分页、二次确认、原子确认/拒绝、授权写入、通知结案与审计日志。 |
| - [x] 安全控制 | 已实现真实 Turnstile、KV 限流、Origin/Content-Type/字段/请求体校验、安全响应头和安全 Cookie。 |
| - [x] 生产静态资源接入 | 静态导出产物从 `out` 由 Worker 提供；支付与订单短链接由 Worker 重写到静态页面。 |
| - [x] QQ Bot 通知与单次审核（阶段 B） | 已实现管理员绑定、webhook 验签与去重、通知发送、受限一次性审核链接。 |
| - [x] 买家访问密钥与登录（阶段 C） | 已实现访问密钥设置、PBKDF2、登录/登出与授权查询。 |
| - [x] 设备、会话、指纹与撤销（阶段 C） | 已实现设备绑定、买家安全 Cookie、指纹风险记录、设备撤销和会话失效。 |
| - [x] 受保护解锁页（阶段 C） | `/bootloader-unlock` 已通过买家会话、QQ 匹配与有效授权保护。 |
| - [x] 管理员 App | 已提供 Expo/React Native 管理员 App：管理员账号密码验证后扫描配对二维码、安全保存设备密钥、获取一次性网页管理面板链接并注册订单推送。 |
| - [x] 加固与验收（阶段 D） | 已包含 Preview mock、容量降级、审计导出、会话轮换演练与单元测试。 |

## 本地开发

```bash
pnpm dev:db
pnpm dev:worker
pnpm dev
```

浏览器访问 `http://localhost:3000`；Next.js 将 `/api/*` 代理到本地 Worker。开发环境仅在 Worker 的 `TURNSTILE_SECRET=dev-bypass` 时允许跳过人机验证，其他环境必须配置真实的 Turnstile site key 与 secret。

首次本地运行前先执行 `cp .dev.vars.example .dev.vars`；`APP_ORIGIN` 必须填浏览器/Next.js 页面地址（默认 `http://localhost:3000`），不是 Worker 地址 `http://127.0.0.1:8787`。管理员密码只在 `/setup` 首次创建账户时设置，网页不接受管理员密码登录。使用 `pnpm dev:local` 时，本地配置服务允许任意 `localhost` 或回环地址端口，避免 Next.js 自动换端口时出现“来源不被允许”。

管理员 App 位于 `apps/admin-app`，通过 `pnpm --filter payment-admin-app start` 启动 Expo 开发服务器。它不是 PWA；首次配对会校验初始化时创建的管理员账号密码，随后扫码、安全保存设备密钥、推送注册和一次性管理面板链接均由 React Native 实现，密码不会写入设备存储。

## 静态构建与部署

```bash
pnpm build:static
pnpm exec wrangler deploy
```

生产站由 Cloudflare Worker 承载静态文件和 API。部署前通过 `wrangler secret put` 配置所有密钥，尤其是 `COOKIE_SIGNING_KEY`、`INITIALIZATION_SECRET`、`TURNSTILE_SECRET`、`WECHAT_QR_PAYLOAD` 与各类 pepper；不要提交 `.dev.vars` 或生产二维码。
