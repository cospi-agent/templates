# AGENTS.md —— cospi-agent/templates 开发契约

> 本文档面向在 `cospi-agent/templates` 仓库内工作的 coding agent 与人类贡献者。用法说明见 `README.md`，模板叠加与安全闸代码真源在主仓 `packages/cli/src/template.ts`。

## 1. 仓库定位与叠加白名单

- **定位**：`cospi create --template <短名>` 的官方模板索引仓（主仓 #50/#57）。根目录 `templates.json` 为短名索引，每个模板一个子目录并包含 `template.json`（`version: 1`、`name` 与索引键一致）。
- **可叠加目录白名单**：仅允许 `skills/`、`hooks/`、`workflows/`、`config/`、`pi-extensions/`。
- **根目录可叠加文件白名单**：仅允许 `.env.example`、`oauth.json`、`otlp.json`、`principals.json`。
- **禁止项**：禁止路径穿越（`..` 或绝对路径）、禁止敏感文件（`.env`、`*.secret`、`*.pem`、`cospi.db*`）、禁止内联明文密钥（所有凭据字段必须使用 `"env:VAR"`）。

## 2. 索引与模板同步

- `templates.json` 每条索引须包含 `repo` 或 `url` 至少其一，可选 `ref`、`subdir`。
- 模板叠加到用户工程后，必须直接通过 `cospi audit`（初始提交一致性），不得留下悬空授权或越界文件。
- 涉及互动式 pi 扩展推荐时，仅写入推荐清单（不直接注入 headless worker）。

## 3. 提交前必跑验收

```bash
node check.mjs
```

零依赖直接运行，必须输出 `check: templates.json 与模板契约一致 ✓` 后方可提交（含生成期过滤口径断言）。

## 4. 声明面与生成期过滤（issue#1，口径真源 DESIGN.md §4 与 filter.mjs）

- `template.json` 声明面字段：`target`（`local` | `cf-workers`，缺省 `local`）；channelChoices 逐条带 `transport`（`webhook` | `long-connection`，派生字段）与 `requires_host`/`min_core_version`；plugins/marketPlugins 带 `requires_host`（可为空数组，须显式）与 `min_core_version`（x.y.z）。
- 硬约束（`check.mjs` 强校验）：`requires_host` 只认封闭三项 `long-connection`/`local-process`/`stdio`；`transport=long-connection` 必须 `requires_host` 含 `long-connection` 且 note 标注「需外部桥接」；`target=cf-workers` 模板声明面不得含 long-connection 渠道（不给选）。
- `requires_host` 按条目现行实现硬依赖诚实声明（宁多勿少，fail-closed）；实现收窄后随 manifest 同步收窄。
- **env 声明纪律（marketplace#21 同款）**：`envVars` 逐条 `{name, required?, secret?, desc}`——`desc` 必填写人话（禁 `env var` 类废话/名字复读），凭据类名字（TOKEN/SECRET/KEY/PASSWORD/AK/OAUTH 等）必标 `secret: true`（脱敏联动）；`check.mjs` 与主仓 `template.ts` 双侧硬门，`note` 词废弃（一律 `desc`）。
- **底座镜像纪律（templates#2）**：`cf-workers/soul.md`、`cf-workers/AGENTS.md` = 核心仓 starter 底座真相源（`packages/cli/templates/`，发包暂存 `packages/cli/builtin/templates/` 同源）的镜像——差异仅限 `<!-- cospi:workers:start -->…<!-- /cospi:workers:end -->` 适配块；`check.mjs` 有核心仓检出（`COSPI_REPO` 或同级 `../cospi`）时逐字 diff 断言，块外漂移 = FAIL。
- **跨形态能力位口径（cospi#111）**：周期任务类（`permissions` 含 `cron`）= 外部调度 Event 源，cf-workers 目标降级标注「由外部调度触发」；agent 发现类（`note` 标注「发现」）= `requires_host`，拦截带「cf-workers 形态只认 ACP 网络注册」指引；Mastra 处理器（`note` 标注「Mastra」）= runtime 能力位，放行 + 警告不硬拦；Inbox 全文搜索 = 可选能力位（FTS5→LIKE 降级）零闸。词表零新增，口径短语全链零拼写漂移。
