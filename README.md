# cospi 官方模板仓（Starter Kit 模板）

`cospi create` 的官方模板索引仓（issue#57）：根目录 `templates.json` 是短名索引，每个模板一个子目录（含 `template.json` 契约与可选叠加文件）。

## 用法

```bash
npx @cospi/cli create demo --template ops-oncall --no-install   # 官方短名 → 本仓索引拉取
npx @cospi/cli create demo --template personal-plus --channels telegram
npx @cospi/cli create demo --template cf-workers                # workers 变体:fetch 入口 + DO SQLite/R2 状态缝
```

自定义拉取面：`COSPI_TEMPLATES_URL=<templates.json URL> npx @cospi/cli create … --template <短名>`（本地静态服务/镜像均可）。

## workers 变体与生成期过滤（issue#1）

- **`cf-workers`**（plain 起步）：workers 形态模板——`fetch(Request) => Response` 入口、零 node:fs/child_process/sqlite/http 硬依赖、状态面走 DO SQLite / R2 缝（消费 core `stores.ts`/`deploy.ts` 接口族）、最小部署文档（生成工程内 `config/cf-workers/DEPLOY.md`）；
- **生成期过滤**：模板声明面带 `target`（`local` | `cf-workers`）与逐渠道 `transport`（`webhook` | `long-connection`，派生字段）/`requires_host`/`min_core_version`；生成时按目标形态消费宿主 `provides_host` 检测结果（非 Node 运行时=空）过滤——长连接渠道（QQ/飞书）不给选或标注「需外部桥接」，本机入口（acp / MCP stdio）不入生成面，跳过≠失败、绝不静默降级放行（对齐主仓 hostGateReason）。口径真源 `filter.mjs`。

## 来源约定

- 索引条目：`{ "repo" | "url", "ref"?, "subdir"? }`——`repo` 为 git 地址（浅克隆），`subdir` 为仓内子目录（**禁止 `..`/绝对路径**），`ref` 为分支/标签。
- 所有模板同受 cospi `template.json` **四道安全硬闸**约束（敏感文件 / 内联明文密钥 / 越权与路径穿越 / 初始提交一致性），模板内绝不能含明文凭据——`env:VAR` 引用 + `.env.example` 是唯一姿势。
- 契约字段与语义见 [cospi 文档](https://cospi-agent.github.io/cospi/plugin-dev) 与 `packages/cli/src/template.ts`（单一真源）。

## 校验

```bash
node check.mjs   # 索引 ↔ 契约 ↔ 安全面 + 声明面/生成期过滤断言(零依赖,CI 必跑)
node filter.mjs ops-oncall --target cf-workers   # 生成期过滤参考实现(标注/拦截演示)
```

新增模板 PR 请同步更新 `templates.json` 并保证 `check.mjs` 绿（索引与模板不同步会被守卫拒绝；channel/插件声明面缺 `transport`/`requires_host`/`min_core_version` 同样被拒）。
