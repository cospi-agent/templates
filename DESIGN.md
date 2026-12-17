# DESIGN.md —— cospi 官方 Starter Kit 模板仓设计契约

> 对应主仓 [docs/DESIGN.md](https://github.com/cospi-agent/cospi/blob/main/docs/DESIGN.md)（§51 统一底座 + 模板叠加），说明 `cospi-agent/templates` 的架构边界与四道安全闸。

## 1. 「统一底座 + 模板叠加」原则

`cospi create` 永远先生成主仓内置的标准数字员工底座（`package.json`、`cospi.json`、标准目录树、`.gitignore` 凭据红线、`.githooks/pre-commit` 审计钩子与受管内置插件），再按模板契约叠加目录与配置。模板不能替代底座，也不能破坏安全红线。

## 2. 三类模板来源与本仓定位

1. **内置短名**（`plain` / `personal` / `team`）：随 `@cospi/cli` 离线开箱；
2. **官方模板仓短名**（本仓 `templates.json`）：如 `ops-oncall`、`personal-plus`，支持 `COSPI_TEMPLATES_URL` 指向私有镜像；
3. **任意 Git 仓库/子目录/本地目录**：浅克隆并剥离 `.git` 后过同一套白名单与安全闸。

## 3. 四道安全硬闸（`check.mjs` + 主仓 `template.ts`）

1. **叠加面白名单**：目录限 `skills / hooks / workflows / config / pi-extensions`，根目录限 `.env.example / oauth.json / otlp.json / principals.json`；
2. **路径安全**：拒绝 `..`、绝对路径与非法 `subdir`；
3. **凭据红线**：拒绝敏感文件与非 `env:` 内联密钥；
4. **初始提交一致性**：叠加产物须先于初始 Git commit 落盘并通过 `cospi audit`。

## 4. workers 变体与生成期过滤（issue#1）

- **workers 变体（`cf-workers`，plain 起步）**：workers 形态全部在四道安全闸内表达——叠加面落 `config/`（白名单内），含 wrangler 配置、`fetch(Request) => Response` 入口、DO SQLite / R2 状态缝与最小部署文档。入口零 `node:fs`/`child_process`/`sqlite`/`http` 硬依赖，消费主仓 core `stores.ts`/`deploy.ts` 接口族（VersionStore/DeployStore/SessionStore/ContentProvider + DeployStages/DeployInput，`import type` 结构消费 + DO/R2 同构 provider 实现）；Git 不进运行时语义（主仓 DESIGN §13）。
- **template.json 声明面扩展**：`target: "local" | "cf-workers"`（缺省 `local`）；channelChoices 逐条声明派生字段 `transport: "webhook" | "long-connection"`（展示/过滤用，不入词表、不另立机制）与 `requires_host`/`min_core_version`（词表封闭三项 `long-connection`/`local-process`/`stdio`，同主仓 #75 PluginEntry）；plugins/marketPlugins 同带 `requires_host`/`min_core_version`。
- **过滤规则（`filter.mjs` 单一真源，`check.mjs` 以它做测试断言）**：目标形态 → `provides_host`（`cf-workers` = 非 Node 运行时恒空——检测面是部署目标，生成机器是 Node 不算数；`local` = detectHostCapabilities()）。条目 `requires_host ⊄ provides_host` → 不给选 + 显式标注（长连接渠道标「需外部桥接」），跳过≠失败、绝不静默降级放行（对齐主仓 hostGateReason 措辞）。长连接渠道（QQ/飞书）在 workers 目标不给选；本机入口（acp / MCP stdio）不入生成面，生成工程文档写明不可用。`min_core_version` 不在生成期裁决（生成面锁最新精确版），由装载闸兜底、声明面形状由 `check.mjs` 校验。
- 声明面字段先在本仓口径落地（`check.mjs` 强校验）；主仓 `TemplateContract`/`planTemplate` 的消费与透传跟进见 issue#1 评论（主仓契约只读）。
- **env 声明纪律（marketplace#21 同款，templates#2）**：`envVars` 声明面 `{name, required?, secret?, desc}`（`desc` 必填写人话、凭据类必 `secret: true`、`note` 词废弃），`check.mjs` 与主仓 `template.ts` 双侧硬门同口径。
- **底座镜像（templates#2）**：`cf-workers/soul.md`/`AGENTS.md` 镜像核心仓 starter 底座（真相源 `packages/cli/templates/`，发包暂存 `packages/cli/builtin/templates/` 同源），差异仅限 `cospi:workers` 适配块；`check.mjs` 有上游检出时逐字 diff 断言（块外漂移 = FAIL）。
- **跨形态能力位登记（cospi#111，裁决真源 Discussion #102 v1.2/v1.2.1）**：周期任务类 = 外部调度 Event 源（cf-workers 降级标注「由外部调度触发」，CF Cron Triggers 打入）；agent 发现类 = `requires_host`（拦截带「cf-workers 形态只认 ACP 网络注册」指引；CLI 扫描、core/daemon 永不扫描）；Mastra 处理器 = runtime 能力位（放行 + 装载期警告不硬拦）；Inbox 全文搜索 = 可选能力位（FTS5→LIKE 降级，零闸）。词表零新增、不造新机制。
