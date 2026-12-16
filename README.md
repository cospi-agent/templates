# cospi 官方模板仓（Starter Kit 模板）

`cospi create` 的官方模板索引仓（issue#57）：根目录 `templates.json` 是短名索引，每个模板一个子目录（含 `template.json` 契约与可选叠加文件）。

## 用法

```bash
cospi create demo --template ops-oncall --no-install     # 官方短名 → 本仓索引拉取
cospi create demo --template personal-plus --channels telegram
```

自定义拉取面：`COSPI_TEMPLATES_URL=<templates.json URL> cospi create … --template <短名>`（本地静态服务/镜像均可）。

## 来源约定

- 索引条目：`{ "repo" | "url", "ref"?, "subdir"? }`——`repo` 为 git 地址（浅克隆），`subdir` 为仓内子目录（**禁止 `..`/绝对路径**），`ref` 为分支/标签。
- 所有模板同受 cospi `template.json` **四道安全硬闸**约束（敏感文件 / 内联明文密钥 / 越权与路径穿越 / 初始提交一致性），模板内绝不能含明文凭据——`env:VAR` 引用 + `.env.example` 是唯一姿势。
- 契约字段与语义见 [cospi 文档](https://cospi-agent.github.io/cospi/plugin-dev) 与 `packages/cli/src/template.ts`（单一真源）。

## 校验

```bash
node check.mjs   # 索引 ↔ 契约 ↔ 安全面(零依赖,CI 必跑)
```

新增模板 PR 请同步更新 `templates.json` 并保证 `check.mjs` 绿（索引与模板不同步会被守卫拒绝）。
