# Vercel 与 Cloudflare 免费层付费授权系统设计方案

> **状态**：已被 `2026-08-25_最终系统设计.md` 取代。金额尾差等被覆盖的决策以最终设计为准。  
> 设计日期：2026-08-25  
> 目标：为按 QQ 号授权的付费服务，提供订单创建、人工核款、管理员审核、QQ 登录和受保护功能页。  
> 结论：**不要在 Vercel Hobby 上部署正式收费站。** 正式生产系统使用 Cloudflare Free；Vercel Hobby 只用于开发预览。若必须让 Vercel 承担正式生产流量，必须改用其付费计划。

## 先决边界

Vercel Hobby 虽然免费，但其官方文档将它限制为非商业、个人使用；本系统收取费用，因此不应将正式网站、订单 API 或管理后台部署在该计划上。Cloudflare Workers Free 的能力足以承担小流量 MVP，但存在每天 100,000 请求和每次调用 10ms CPU 的硬限制。免费额度超出时部分服务会拒绝请求，而不是自动扩容或按量付费。

本方案的“免费”仅指 Vercel/Cloudflare 平台资源。自定义域名注册、微信个人收款、管理员上网设备，以及任何 Telegram/邮件/短信提醒均不在内。个人收款码的人工审核模式也不等于支付平台的自动支付确认。

## 推荐部署结论

| 环境 | 平台 | 用途 | 是否承载真实付费流量 |
| --- | --- | --- | --- |
| 本地 | Node.js + Wrangler | 开发、D1 本地数据库、端到端测试。 | 否 |
| Preview | Vercel Hobby | 每个 Git 分支的 Next.js 页面预览；只用演示数据库或 mock 数据。 | 否 |
| 生产 | Cloudflare Workers Free + Static Assets + D1 | 一个应用同时提供静态页面、API、鉴权、订单和后台。 | 是 |
| DNS/WAF | Cloudflare Free | 自定义域名 DNS、TLS、基础 DDoS 防护、Turnstile。 | 是 |

这不是“Vercel + Cloudflare 双活”。让同一订单 API 在两个免费平台分别写入数据会引入跨平台一致性问题，且没有可靠队列或主从数据库。生产只有一个写入权威：**Cloudflare D1**。

## 架构图

```mermaid
flowchart LR
    U[买家浏览器] --> CF[Cloudflare DNS and TLS]
    A[管理员浏览器] --> CF
    CF --> W[Worker with static assets]
    W --> T[Turnstile verification]
    W --> D[(D1 SQLite)
orders and entitlements]
    W --> K[(Workers KV)
rate limits and short sessions]
    W --> Q[Cloudflare Queue optional]
    Q --> N[Optional external notification]
    U --> WC[WeChat personal QR]
    A --> AD[Admin dashboard]
    V[Vercel Hobby preview] -. build-only .-> P[Mock API or isolated preview D1]
```

### 为什么选单个 Cloudflare Worker

免费 Workers 的 CPU 配额只有每请求 10ms，因此应用必须小而直接：静态 React/Vite 页面、Hono 路由、参数校验、短 SQL 查询和 Web Crypto。不能在请求内做大图像处理、大量密码哈希、报表扫描、轮询等待或网络重试。

单 Worker 直接绑定 D1 和 KV，避免 Vercel 函数访问外部数据库的连接、地域、凭据和延迟问题。收款二维码不是文件上传系统：将二维码原始内容作为 Worker secret 或 D1 的受保护配置，在浏览器用轻量二维码库即时渲染。这样无需 R2、Blob 或图片 CDN。

## Cloudflare 免费资源分配

| 资源 | 使用方式 | 免费边界与设计约束 |
| --- | --- | --- |
| Workers/Pages Functions | 一个生产 Worker，部署静态 React 资源和 API。 | 100,000 请求/天、10ms CPU、128MB 内存、5 个 cron trigger/账号。让绝大多数页面静态缓存，API 不做高 CPU 工作。 |
| D1 | 一个主数据库保存订单、授权、审核和审计记录。 | 5M 行读/天、100K 行写/天、5GB 总容量、单数据库 500MB。每个查询必须带索引；D1 单库写入是串行的，适合低频订单。 |
| Workers KV | 每 IP 限流计数器、管理员短会话、Turnstile 重放标记。 | 100K 读/天、1K 写/天、1GB；不能作为订单或授权真相来源，且每日写入上限低。 |
| Turnstile | 购买表单、管理员登录表单。 | 免费计划可用于生产，最多 20 个 widget、无限验证请求；服务端必须验证 token，不能只依赖前端。 |
| Queues | 可选：向管理员或外部 webhook 发通知。 | 免费层 10,000 次操作/天、消息 24 小时保留；一条成功消息通常约 3 次操作。无通知渠道时不部署它。 |
| Cloudflare DNS/TLS | DNS 托管、HTTPS、缓存静态资源。 | 自定义域名本身并不免费；所有 API 响应必须 `Cache-Control: no-store`。 |

上述限额来自 2026-08-25 读取的官方文档，平台规则可能变化，部署当天必须重新核对。

## 产品流与状态机

### 买家至授权的真实流程

```mermaid
sequenceDiagram
    actor Buyer as 买家
    participant App as Cloudflare Worker
    participant DB as D1
    participant Pay as 微信个人收款码
    actor Admin as 管理员

    Buyer->>App: 打开首页并点击购买
    App->>App: 验证 Turnstile 和 QQ 格式
    App->>DB: 原子创建订单并保留唯一尾差
    DB-->>App: orderPublicToken, amount, memo, expiry
    App-->>Buyer: 显示二维码、应付金额、备注码
    Buyer->>Pay: 扫码转账并填写备注码
    Buyer->>App: 点击“我已付款”
    App->>DB: PENDING_PAYMENT -> AWAITING_REVIEW
    App-->>Admin: 后台待审核列表出现订单
    Admin->>App: 核对实际收款后点击确认
    App->>DB: 事务内确认订单并创建授权记录
    DB-->>App: APPROVED, entitlement created
    Buyer->>App: 轮询订单状态并设置访问密钥
    Buyer->>App: 登录后访问受保护功能页
```

系统只能确认“管理员已人工审核”，不能确认“微信已自动到账”。用户的付款备注码和点击“我已付款”只是帮助人工匹配的线索，不能作为自动发货依据。

### 订单状态

```mermaid
stateDiagram-v2
    [*] --> PENDING_PAYMENT: 创建订单并分配尾差
    PENDING_PAYMENT --> AWAITING_REVIEW: 买家提交付款声明
    PENDING_PAYMENT --> EXPIRED: 过期且未申报付款
    AWAITING_REVIEW --> APPROVED: 管理员确认到账
    AWAITING_REVIEW --> REJECTED: 管理员拒绝
    AWAITING_REVIEW --> REVIEW_REQUIRED: 到期仍待人工核验
    APPROVED --> [*]
    REJECTED --> [*]
    EXPIRED --> [*]
    REVIEW_REQUIRED --> APPROVED: 管理员补核
    REVIEW_REQUIRED --> REJECTED: 管理员判定未到账
```

`REVIEW_REQUIRED` 很关键：买家可能已在临界时间付款。不能因为订单超过 15 分钟就自动释放金额尾差并把钱视为未付；那会把一笔晚到的真实付款与下一笔订单混淆。

## URL、会话与授权设计

### 不把 QQ 号当密码

`/bootloader-unlock?code=<QQ>` 可以作为用户想访问的产品路由，但不得单独授权。QQ 号会写入浏览器历史、Referer、访问日志和截图。推荐行为：

1. 用户访问该地址，Worker 校验 QQ 格式为 5 到 12 位数字。
2. Worker 读取当前加密签名 session 中的 `qq`。
3. 只有 `session.qq === code`、对应授权有效且产品范围匹配时，才返回页面。
4. 未登录时跳转 `/login?next=/bootloader-unlock%3Fcode%3D...`；无有效授权时跳回首页，不泄露“该 QQ 是否购买过”。

购买审核完成后，用户设置一个访问密钥。数据库只保存其 PBKDF2 派生哈希与随机 salt；由于 Free Worker 的 10ms CPU 限制，不要在每次请求做昂贵密码计算。登录时做一次受控 PBKDF2 校验，成功后签发 24 小时 HttpOnly、Secure、SameSite=Lax 的加密 session cookie；后续请求只验证 HMAC/session 版本。将管理员入口交给 Cloudflare Access 的邮箱允许名单，或至少与买家会话使用完全不同的管理员凭据和 cookie 名称。

### 路由契约

| 方法 | 路径 | 鉴权 | 作用 |
| --- | --- | --- | --- |
| `POST` | `/api/orders` | Turnstile + 频率限制 | 验证 QQ，创建订单，返回支付指令。 |
| `GET` | `/api/orders/:publicToken` | 订单短 token | 返回状态、金额、过期时间；完成前不返回授权内容。 |
| `POST` | `/api/orders/:publicToken/paid` | Turnstile + 频率限制 | 幂等地表示买家已付款，转待审核。 |
| `POST` | `/api/auth/set-access-key` | 已审核订单短 token | 首次设置访问密钥，令短 token 一次性失效。 |
| `POST` | `/api/auth/login` | Turnstile | QQ + 访问密钥建立买家会话。 |
| `GET` | `/bootloader-unlock?code=...` | 买家 session | 校验 QQ 和授权后服务端渲染功能页。 |
| `GET` | `/admin/orders?status=awaiting_review` | 管理员身份 | 待审核订单分页列表。 |
| `POST` | `/admin/orders/:id/approve` | 管理员身份 + Origin | 原子确认收款并写授权。 |
| `POST` | `/admin/orders/:id/reject` | 管理员身份 + Origin | 记录拒绝原因。 |

`publicToken` 使用至少 256 位随机数，数据库仅存 SHA-256 哈希；不要让用户通过递增 ID 或订单号访问订单。任何写操作都校验 `Content-Type`、Origin、请求大小、schema 和幂等性。

## D1 数据模型

金额用整数分存储，避免 JavaScript 浮点误差。时间一律 ISO-8601 UTC 字符串或 Unix 毫秒；界面再转换到本地时区。

```sql
CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  public_token_hash TEXT NOT NULL UNIQUE,
  qq TEXT NOT NULL,
  product_code TEXT NOT NULL,
  base_amount_cents INTEGER NOT NULL,
  pay_amount_cents INTEGER NOT NULL,
  tail_cents INTEGER NOT NULL,
  payment_memo TEXT NOT NULL,
  status TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  submitted_at INTEGER,
  reviewed_at INTEGER,
  reviewed_by TEXT,
  reject_reason TEXT,
  created_at INTEGER NOT NULL,
  CHECK (status IN ('PENDING_PAYMENT','AWAITING_REVIEW','APPROVED',
                    'REJECTED','EXPIRED','REVIEW_REQUIRED')),
  CHECK (tail_cents BETWEEN 1 AND 99)
);

CREATE INDEX idx_orders_status_expiry ON orders(status, expires_at);
CREATE INDEX idx_orders_qq_product ON orders(qq, product_code, created_at DESC);

CREATE TABLE amount_reservations (
  product_code TEXT NOT NULL,
  base_amount_cents INTEGER NOT NULL,
  tail_cents INTEGER NOT NULL,
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
  reserved_until INTEGER NOT NULL,
  PRIMARY KEY (product_code, base_amount_cents, tail_cents)
);

CREATE TABLE entitlements (
  id TEXT PRIMARY KEY,
  qq TEXT NOT NULL,
  product_code TEXT NOT NULL,
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
  status TEXT NOT NULL,
  starts_at INTEGER NOT NULL,
  ends_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (qq, product_code)
);

CREATE TABLE credentials (
  qq TEXT PRIMARY KEY,
  salt TEXT NOT NULL,
  access_key_hash TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY,
  actor_type TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  order_id TEXT,
  metadata_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
```

不要为“一个 QQ 多次购买同一永久产品”使用上述 `UNIQUE (qq, product_code)`，除非业务明确只允许一份永久授权。若允许续费，改成 `entitlements` 追加记录，并在查询时以有效期最长的一条为准。

## 原子订单创建与金额尾差

个人收款码没有可信的自动回执，尾差仅为人工核验服务。创建订单在一个 D1 batch/transaction 中进行：

1. 对同一 QQ、同一产品，若已经存在未过期的 `PENDING_PAYMENT` 或 `AWAITING_REVIEW` 订单，返回原订单，而非再分配尾差。
2. 删除仅限 `PENDING_PAYMENT` 且已过期的金额预留；`AWAITING_REVIEW` 的预留不能自动删除。
3. 随机打乱 `1..99` 的尾差候选，尝试 `INSERT OR IGNORE` 写入 `amount_reservations`。
4. 第一条插入成功即创建订单，时间设为当前时间加 15 分钟。
5. 99 个尾差均冲突时返回“当前订单较多，请稍后重试”，不能复用一个仍待核验订单的金额。

D1 的单库写入串行化使该事务适合低频场景；所有普通查询必须依据索引，禁止后台用 `SELECT *` 扫描历史订单。管理员审核通过或拒绝后释放对应预留。审核中的订单在 30 分钟后转为 `REVIEW_REQUIRED`，继续保留预留直到管理员处理。

## 管理员审核设计

管理员不会自动收到支付平台证明。最低可行方案是管理员登录 `/admin/orders`，按照待审核列表人工查看微信收款记录；管理操作必须二次确认。

审核界面显示：订单号、QQ、商品、应收金额、随机备注码、创建/申报时间、收款码标识和买家备注。它不应显示或记录买家支付截图，除非有明确的隐私告知、保留期限和访问审计。

点击“确认到账”时只执行一次事务：

```text
BEGIN IMMEDIATE
  检查订单状态为 AWAITING_REVIEW 或 REVIEW_REQUIRED
  更新订单为 APPROVED，写审核人和时间
  创建/延长 entitlement
  删除金额预留
  写 audit_logs（不记录完整支付凭据）
COMMIT
```

同一订单第二次提交审核应返回已完成结果，不再创建第二份授权。任何拒绝、撤销、人工补发必须写独立审计行；不要把历史订单覆盖成不存在。

## 过期、通知与后台任务

免费层不适合把可靠性建立在常驻进程、Vercel Function `setTimeout` 或长轮询上。

| 需求 | 设计 | 原因 |
| --- | --- | --- |
| 买家页面倒计时 | 客户端按 `expires_at` 显示；每次 API 读操作按订单自身过期时间纠正状态。 | 无需后台扫描。 |
| 未付款过期 | `GET order`、`POST paid` 和创建同 QQ 新订单前，都条件更新该订单为 `EXPIRED`。 | 只处理被访问的订单，低 CPU、低写入。 |
| 待审核超时 | 管理员列表查询时显示并批量标记为 `REVIEW_REQUIRED`；可加一个低频 cron，每次最多处理 20 条。 | 绝不能自动释放该状态的尾差。 |
| 管理员通知 | 最稳妥的免费方案是管理员定期访问后台；可选 Queues + Telegram/自建 webhook。 | Vercel/Cloudflare 不提供免费的可靠手机消息通道。 |
| 回调重试 | MVP 不提供外部 webhook；日后启用时用 Queues、事件 ID、HMAC 与死信记录。 | 不能在 HTTP 请求内 fire-and-forget。 |

若使用 Cron Trigger，任务必须在 10ms CPU 内完成。不要写“每分钟扫描所有订单”的 SQL；使用 `(status, expires_at)` 索引、限制批量大小，并把它视为体验优化而非正确性前提。

## 安全与滥用控制

| 威胁 | 控制措施 |
| --- | --- |
| 刷单、尾差耗尽 | 购买与“已付款”均验证 Turnstile；KV 按 IP + QQ 限制创建次数；同 QQ 未完成订单只保留一张。KV 失效时采取保守拒绝。 |
| QQ 枚举 | 首页和受保护路由对无授权 QQ 返回相同响应；不提供“该 QQ 是否购买”的公开接口。 |
| URL 泄露 | `code` 不授权；订单用随机 public token；响应 `Referrer-Policy: same-origin`。 |
| CSRF | 所有 cookie 写接口校验 Origin；会话 cookie `HttpOnly; Secure; SameSite=Lax`。 |
| 管理员误操作 | Cloudflare Access 邮箱允许名单、二次确认、审核备注、不可变审计记录。 |
| 伪造审核 | 审核 endpoint 只接受管理员身份，事务使用条件更新，绝不从客户端接受订单状态。 |
| 密钥泄露 | 只用 Worker Secrets 保存 session HMAC key、二维码内容和管理员配置；不提交 `.dev.vars`。密钥轮换时提升 credentials/session version。 |
| 数据最小化 | QQ 只为授权匹配使用；订单表不收集姓名、身份证、支付截图。设置保留期限并支持手工删除。 |

Worker Free 的 KV 每日只有 1,000 次写入，不能把每次页面访问都写入限流器。只对高风险行为写入：创建订单、提交付款、登录失败和管理员登录。读操作可使用固定窗口计数器；达到 KV 写上限时，购买 API 返回受控的“稍后再试”，而不是放弃限流。

## 实现分层

Cloudflare Worker 运行时不是 Node.js 服务器。生产代码用 Web 标准 API、Hono 或原生 Worker handler；不要依赖 Node 的 `fs`、TCP 数据库驱动、Express session 或 Next.js 的 Node-only API。

```text
src/
  worker.ts                 # fetch/scheduled 入口与路由注册
  middleware/
    security.ts             # headers、Origin、请求大小
    session.ts              # 买家/管理员会话解析
    turnstile.ts            # 服务端 token 验证
    rate-limit.ts           # KV 固定窗口
  domain/
    orders.ts               # 创建、提交、过期与读取
    approvals.ts            # 审核和授权事务
    auth.ts                 # 访问密钥和 session
    entitlements.ts         # 功能页授权判定
  db/
    migrations/             # D1 SQL migrations
  web/
    buyer/                  # React 静态页面
    admin/                  # 管理员静态页面
wrangler.jsonc
```

`wrangler.jsonc` 只声明 D1、KV、静态 assets 和必要的 cron；生产密钥通过 `wrangler secret put` 设置。Vercel Preview 从同一 Git 仓库构建网页，但使用环境变量 `PUBLIC_API_MODE=mock`，不得连接生产 D1、KV、管理员 cookie 域或真实二维码。

## 容量预算与降级

一个典型订单可以产生约 8 至 15 个动态请求：加载支付状态、创建订单、提交付款、管理员列表和审核、首次设密钥、登录和受保护页。按 10 个请求/订单估算，100,000 次 Workers 请求/天相当于约 10,000 笔订单/天的理论上限；实际应以 10% 至 20% 为安全阈值，避免异常流量耗尽配额。

D1 的 100,000 行写/天通常不是低频人工审核的瓶颈。真正风险是爬虫、页面轮询和缺少索引。买家状态轮询间隔设为 15 秒，在订单进入最终状态后立即停止；服务端为静态首页、商品说明和脚本设置长缓存，为账户/订单接口严格禁缓存。

当任一免费额度接近阈值时：

1. 关闭新订单创建，仅展示维护页和已购用户的只读入口。
2. 保留管理员审核和已购用户访问，因为这两项对已付款用户优先级最高。
3. 从 Cloudflare dashboard 导出 D1 备份，确认异常请求来源。
4. 不通过删除订单或放宽审核来恢复服务。

## 不应采用的设计

| 方案 | 为什么不合适 |
| --- | --- |
| Vercel Hobby 部署收费生产站 | 官方使用条款限制为非商业/个人用途。 |
| 仅凭 `/bootloader-unlock?code=QQ` 放行 | QQ 非秘密且 URL 会泄露。 |
| 用户点击“已付款”自动开通 | 个人收款码没有可信服务器回调。 |
| Vercel 与 Cloudflare 同时写订单 | 无跨平台事务，容易重复审核、双重授权或状态不一致。 |
| KV 存订单/授权 | 最终一致且有每日写上限，不适合作为交易真相。 |
| 每秒轮询或常驻 WebSocket | 免费请求额度很快耗尽；人工审核不需要实时推送。 |
| 自动释放待审核订单尾差 | 晚到付款会与新订单发生人工匹配歧义。 |
| 将支付截图长期保存 | 不必要地扩大敏感数据和合规风险。 |

## 部署步骤

1. 把域名 DNS 托管到 Cloudflare，开启 HTTPS；域名本身需自行持有。  
2. 创建 D1 数据库，执行迁移，创建 KV namespace；配置 Turnstile 的购买和登录 widgets。  
3. 使用 `wrangler secret put` 写入 session 签名密钥、访问密钥 pepper、Turnstile secret 及管理员配置。  
4. 配置静态二维码内容，部署 Worker 到生产域名。  
5. 创建一个仅能访问 `/admin/*` 的管理员账号/Access 策略，验证普通买家无法访问该路径。  
6. 为以下场景做手工验收：同 QQ 重复下单、99 个尾差耗尽、15 分钟过期、晚到付款、两次并发审核、未授权 QQ 访问、cookie 被删除后访问、Turnstile 失败。  
7. 仅将 Git 分支 Preview 部署到 Vercel，确保 Preview 不含真实收款码、生产 Worker secret 或生产数据。  

## Evidence -> Finding -> Path

### E-001

- title: Vercel Hobby 使用范围与免费资源
- observed_at: 2026-08-25
- source_type: network
- source_ref: https://vercel.com/docs/plans/hobby.md
- content_hash: n/a
- artifact_path: n/a
- repro_command: `curl.exe -L -s https://vercel.com/docs/plans/hobby.md`
- raw_excerpt: Hobby is free for personal, non-commercial use; listed quota includes 1M function invocations, 1M edge requests, and a 5 minute maximum Function duration.
- linked_workitem: n/a
- supersedes: none

### E-002

- title: Cloudflare Workers Free 限制
- observed_at: 2026-08-25
- source_type: network
- source_ref: https://developers.cloudflare.com/workers/platform/limits/index.md
- content_hash: n/a
- artifact_path: n/a
- repro_command: `curl.exe -L -s https://developers.cloudflare.com/workers/platform/limits/index.md`
- raw_excerpt: Free has 100,000 requests/day, 10ms CPU/request, 128MB memory and 5 cron triggers/account.
- linked_workitem: n/a
- supersedes: none

### E-003

- title: Cloudflare D1 Free 限制
- observed_at: 2026-08-25
- source_type: network
- source_ref: https://developers.cloudflare.com/d1/platform/pricing/index.md
- content_hash: n/a
- artifact_path: n/a
- repro_command: `curl.exe -L -s https://developers.cloudflare.com/d1/platform/pricing/index.md`
- raw_excerpt: Free includes 5M rows read/day, 100K rows written/day and 5GB storage; limits reset daily at UTC midnight.
- linked_workitem: n/a
- supersedes: none

### F-001

- title: Vercel Hobby 不能作为收费生产站的合规部署目标
- severity: high
- category: misconfig
- status: validated
- evidence_ids: [E-001]
- location: production hosting plan
- impact: 生产部署可能违反平台使用范围并被暂停，订单和已购用户访问都会受影响。
- confidence: high
- repro_steps:
  1. 阅读 E-001 的官方 Hobby 计划文档。
  2. 对照本产品的收费和人工审核业务性质。
- remediation: 正式流量使用 Cloudflare Free，Vercel 限于 preview；或购买 Vercel Pro。
- optional_attack:

### F-002

- title: 免费层不适合高频轮询、重计算或跨平台双写
- severity: medium
- category: design
- status: validated
- evidence_ids: [E-002, E-003]
- location: Worker request path and D1 persistence
- impact: 额度耗尽或 CPU 超限会造成购买、审核或登录请求失败；双写会造成订单状态不一致。
- confidence: high
- repro_steps:
  1. 阅读 E-002 的 100K 请求/天和 10ms CPU 限制。
  2. 阅读 E-003 的 D1 每日写入限制与单库特性。
- remediation: 单一 Cloudflare 写模型、低频轮询、索引查询、惰性过期和有界 cron。
- optional_attack:

### P-001

- title: 生产订单到授权调用路径
- path_type: callflow
- start: 买家提交购买表单
- goal: QQ 获得受保护服务访问权
- steps:
  1. action: Worker 校验 Turnstile、QQ 和速率限制，D1 原子创建订单与尾差预留. evidence: E-002, E-003. finding: F-002
  2. action: 买家声明付款，订单进入待人工审核. evidence: E-003. finding: none
  3. action: 管理员核对收款后用条件事务确认，写授权与审计记录. evidence: E-003. finding: none
  4. action: QQ 加访问密钥建立 session，受保护页按 session 与授权放行. evidence: E-002. finding: none
- residual_risks: 人工核款不可替代官方支付回调；额度、平台政策和个人码规则可能变化。

## 最终建议

在“只使用免费服务”的硬约束下，采用 Cloudflare Worker + D1 的单体生产架构，牺牲即时推送和复杂异步能力，换取清晰的数据一致性和低运维成本。Vercel Hobby 仅做 Preview，不进入正式交易路径。系统量增长、需要可靠手机通知、自动支付确认、退款、多人后台或正式商业 SLA 时，免费层不再是合理边界，应先迁移到合规支付渠道和可付费的托管服务。
