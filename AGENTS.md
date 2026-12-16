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

零依赖直接运行，必须输出 `check: templates.json 与模板契约一致 ✓` 后方可提交。
