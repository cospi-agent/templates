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
