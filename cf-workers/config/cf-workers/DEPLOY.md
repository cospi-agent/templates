# cf-workers 变体部署面(issue#1 / cospi#76 分期 2)

生成工程的 workers 形态:入口 `fetch(Request) => Response`(本目录 `worker.ts`),零
node:fs / node:child_process / node:sqlite / node:http 硬依赖;状态面 = DO SQLite(`COSPI_DO`)与
R2 对象库(`COSPI_OBJECTS`)两道缝,消费 `@cospi/core` stores.ts / deploy.ts 接口族
(VersionStore / DeployStore / SessionStore / ContentProvider;DeployStages/DeployInput 消费部署状态机)。
Git 不进运行时语义(DESIGN §13)——workers 全程零 git 进程。

## 本地最小闭环(wrangler dev / Miniflare)

```bash
npx wrangler@4.172.1 dev --config config/cf-workers/wrangler.toml
```

1. **鉴权**:请求带 `Authorization: Bearer <COSPI_TOKEN>`(未带=401);本地 `wrangler dev` 的令牌写 `.dev.vars`,线上经 `npx wrangler@4.172.1 secret put COSPI_TOKEN` 注入;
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

- `daemon.secret` / `COSPI_TOKEN` → Wrangler secrets(`npx wrangler@4.172.1 secret put COSPI_TOKEN`);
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

## 部署到线上(端到端序列)

1. **构建面板产物**:webview 的 vite 构建产出 `web/`(构建会清空 `web/`);不带面板的部署跳过第 3 步即可。
2. **wrangler 配置**:核对 `config/cf-workers/wrangler.toml` 绑定——DO(`COSPI_DO`,类 `CospiState`)与
   R2(`COSPI_OBJECTS`,bucket `cospi-objects`)两道缝齐;migrations `v1`(`new_classes = ["CospiState"]`)
   已在配置里,`wrangler deploy` 自动上迁移。R2 bucket 先建:

   ```sh
   npx wrangler@4.172.1 r2 bucket create cospi-objects
   ```

   静态面板需要时放开 `[assets]` 注释(`directory = "../../web"`、`not_found_handling = "single-page-application"`、`run_worker_first = ["/api/*"]`)。
3. **`web/_headers` 落位**:照上文缓存映射 heredoc 写一次——vite 构建会清空 `web/`,故**每次构建后、deploy 前**都重写。
4. **密钥注入**:`npx wrangler@4.172.1 secret put COSPI_TOKEN`(接入令牌),`COSPI_MODEL_URL` / `COSPI_MODEL_KEY` /
   `COSPI_MODEL_ID` 同法注入;本地 `wrangler dev` 不读线上 secret,同名键写 `.dev.vars`。
5. **部署**:`npx wrangler@4.172.1 deploy --config config/cf-workers/wrangler.toml`;已部署过又改 DO 类名
   = 追加新 migration tag,绝不改旧 tag。
6. **冒烟**:最小闭环五件事逐条过(域名换自己的 Workers 域名):

   ```sh
   curl -s -o /dev/null -w '%{http_code}\n' "https://<worker>.workers.dev/api/usage"                # 401=未带 token,鉴权面符合预期
   curl -s -X POST "https://<worker>.workers.dev/api/triggers" -H "Authorization: Bearer $COSPI_TOKEN" -d '{"text":"smoke"}'
   curl -s -X POST "https://<worker>.workers.dev/api/chat" -H "Authorization: Bearer $COSPI_TOKEN" -d '{"text":"smoke"}'
   curl -s "https://<worker>.workers.dev/api/usage" -H "Authorization: Bearer $COSPI_TOKEN"         # usage_ledger 落账
   curl -sN "https://<worker>.workers.dev/api/events" -H "Authorization: Bearer $COSPI_TOKEN"       # SSE 流,?since= 续传
   ```

   版本/部署面同法冒烟:`POST /api/versions`(manifest 入库)→ `POST /api/deploy`(validate → prepare → activate);
   挂了 `[assets]` 时开 `https://<worker>.workers.dev/panel` 看票行与审计包导出入口。

## 失败排查(常见报错 → 处置)

| 现象 / 报错 | 处置 |
| --- | --- |
| `401 {"error":"unauthorized"}` | 请求没带 `Authorization: Bearer <COSPI_TOKEN>`,或 token 与服务侧不一致:线上 `npx wrangler@4.172.1 secret put COSPI_TOKEN` 重注入,本地把同名键写 `.dev.vars`(dev 不读线上 secret) |
| `Cannot create Durable Object` / `Class CospiState not found` | DO 迁移没生效:migrations `v1`(`new_classes = ["CospiState"]`)在 wrangler.toml,重跑 `npx wrangler@4.172.1 deploy`;改过类名就追加新 migration tag,绝不改旧 tag |
| `NoSuchBucket` / R2 读写 404 | bucket 没建或名字不一致:`npx wrangler@4.172.1 r2 bucket create cospi-objects`,与 wrangler.toml 的 `bucket_name` 对齐 |
| 面板 404 / SPA 深链刷新 404 | `[assets]` 没放开或 `not_found_handling` 不是 `single-page-application`;`run_worker_first = ["/api/*"]` 必须带,否则 `/api/*` 被静态回退吃掉 |
| 面板改了不生效 / 样式是旧的 | `web/_headers` 缺位或 index 被缓存:`_headers` 每次构建后、deploy 前写一次(index `no-store` / 哈希资产 `immutable`) |
| 本地 `wrangler dev` 缺 token / 启动即退 | `.dev.vars` 缺 `COSPI_TOKEN`;Node 须 ≥ 23.6;配置路径用 `--config config/cf-workers/wrangler.toml` |
| 模型调用失败 / `usage_ledger` 不落账 | `COSPI_MODEL_URL` / `COSPI_MODEL_KEY` / `COSPI_MODEL_ID` 未注入,或上游非 OpenAI 兼容 chat/completions;先 `GET /api/usage` 看是否落行 |
| QQ / 飞书等长连接渠道不可选 | 非 Node 宿主 `provides_host` 为空,生成期已按 `filter.mjs` 拦截并标注「需外部桥接」——属正常保护,不是部署失败 |
| 发版后要回滚 | `POST /api/deploy` 指旧 manifest re-activate(每版保留上一版引用);语义红线:回滚 ≠ 撤销已发消息/外部提交等副作用 |

## 锁版纪律(cospi#73)

- `@cospi/*` 与传递依赖精确锁版、`overrides` 钉传递依赖、lockfile 入库——基座已带(`cospi create` 产物);
- wrangler 经 `npx wrangler@4.172.1` 钉版,单一真源是本仓 `check.mjs` 的 `WRANGLER` 常量,部署文档与 CI
  同钉同一版本(`check.mjs` 会拒绝占位符与不一致钉版);模板不能改 `package.json`——底座保护文件,故不走
  devDependency。

## 边界

- 本面是最小闭环路由(鉴权/建单/调模型/落账/状态推送/版本激活);完整 daemon 治理面随后续 workers 装配对齐;
- 同步层(CursorStore 对账)不在本变体内;会话层已按 SessionStore 五件套 + 检查点落位,查看历史/续跑/分叉分开。
