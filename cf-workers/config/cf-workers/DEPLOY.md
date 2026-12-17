# cf-workers 变体部署面(issue#1 / cospi#76 分期 2)

生成工程的 workers 形态:入口 `fetch(Request) => Response`(本目录 `worker.ts`),零
node:fs / node:child_process / node:sqlite / node:http 硬依赖;状态面 = DO SQLite(`COSPI_DO`)与
R2 对象库(`COSPI_OBJECTS`)两道缝,消费 `@cospi/core` stores.ts / deploy.ts 接口族
(VersionStore / DeployStore / SessionStore / ContentProvider;DeployStages/DeployInput 消费部署状态机)。
Git 不进运行时语义(DESIGN §13)——workers 全程零 git 进程。

## 本地最小闭环(wrangler dev / Miniflare)

```bash
npx wrangler@<精确版> dev --config config/cf-workers/wrangler.toml
```

1. **鉴权**:`Authorization: Bearer <COSPI_TOKEN>`(未带=401;令牌经 Wrangler secret 注入);
2. **建单**:`POST /api/triggers`(`{"text": "..."}`)→ Trigger → Ticket(stage=open);
3. **调模型 + 落账**:`POST /api/chat`(`{"text": "..."}`)→ 上游模型调用 → `usage_ledger` 落账,
   Assignment 会话五件套钉开跑版本(资产版本/模型引用/工具权限快照/消息与工具调用/恢复检查点);
4. **状态推送**:`GET /api/events`(SSE text/event-stream,游标 `?since=` 续传);
5. **版本/部署**:`POST /api/versions`(内容寻址 manifest 入库,blob 镜像 R2)→ `POST /api/deploy`
   (validate → prepare → activate,取用统一 fetch(digest) → verify(hash) → materialize;失败自动
   re-activate 上一版;回滚 ≠ 撤销已发副作用)。

即 cospi#76 验收的「零 git 进程四件事」在真 Workers 上的落点:鉴权 → 建单 → 调模型 → 落账 → 状态推送。

## 存储绑定

- **DO SQLite(`COSPI_DO`)**:数据面(`trigger_msg`/`ticket`/`usage_ledger`/`domain_events`,schema 镜像
  `@cospi/core` schema.ts 表真相源)+ 会话/部署表(SessionStore 五件套 + 检查点、DeployStore 激活链);
  `storage.sql` 经 `SqliteDriver` 同构缝注入(core db.ts 驱动缝,DO/KV 形态同构可换);
- **R2(`COSPI_OBJECTS`)**:内容寻址对象库(VersionStore blob 与审计导出;KV 可换,provider 可插拔);
- 内容取用协议:fetch(digest) → verify(hash) → materialize(provider 归调用侧)。

## 鉴权与客户端面(客户端是消费者不是风险点)

- `daemon.secret` / `COSPI_TOKEN` → Wrangler secrets(`npx wrangler@<精确版> secret put COSPI_TOKEN`);
  面板与 `cospi tui` / `cospi chat` 统一凭 token 接入:设 `COSPI_URL` 为 Workers 域名即可(守住
  HTTP API + token 鉴权 + 事件流契约,未来 desktop / app 端同一契约零后端改动);
- **静态面板** → Workers Static Assets:构建产物 `web/` 挂 `[assets]`(wrangler.toml 已留位,
  `not_found_handling = "single-page-application"` 承接 SPA 深链回退);缓存语义照 daemon 映射
  (index no-store / 哈希资产 immutable,与 daemon `mountPanel` 同语义)——`web/_headers` 落位是
  **部署步骤**(vite 构建会清空 `web/`,每次构建后、`wrangler deploy` 前写一次):

  ```sh
  cat > web/_headers <<'EOF'
  /index.html
    Cache-Control: no-store

  /assets/*
    Cache-Control: public, max-age=31536000, immutable
  EOF
  ```

- **实时推送**:先 SSE(Workers 流式、无 DO 依赖);WebSocket Hibernation(需 DO)后置;
- **本机入口不可用**:`cospi acp`(仅本机回环是 spec 红线)与 MCP stdio 窄门在 workers 部署下不提供;
- **长连接渠道(QQ/飞书)不给选**:需外部桥接(常驻桥接进程持长连接,经 RemoteChannelAdapter 契约对接
  核心 ingest/出站);生成期过滤口径见模板仓 `filter.mjs`(非 Node 目标按 provides_host 检测拦截并标注)。

## 锁版纪律(cospi#73)

- `@cospi/*` 与传递依赖精确锁版、`overrides` 钉传递依赖、lockfile 入库——基座已带(`cospi create` 产物);
- wrangler 经 `npx wrangler@<精确版>` 钉版并在部署文档/CI 同钉同一版本(模板不能改 `package.json`——
  底座保护文件,故不走 devDependency)。

## 边界

- 本面是最小闭环路由(鉴权/建单/调模型/落账/状态推送/版本激活);完整 daemon 治理面随后续 workers 装配对齐;
- 同步层(CursorStore 对账)不在本变体内;会话层已按 SessionStore 五件套 + 检查点落位,查看历史/续跑/分叉分开。
