// issue#57 索引与模板同步守卫:校验 templates.json 索引 ↔ 各模板 template.json 契约,零依赖(node 直跑)。
// 规则:索引名扁平合法;条目 repo|url 至少一个,ref/subdir 无穿越;模板 version=1、name 一致、overlay 白名单、无敏感文件、无明文密钥特征。
// issue#1 生成期过滤口径:target/transport/requires_host/min_core_version 声明面强校验 + filter.mjs 过滤断言(标注/拦截)。
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { HOST_CAPABILITIES, TRANSPORTS, filterForTarget } from "./filter.mjs";

const root = resolve(import.meta.dirname);
let fails = 0;
const bad = (m) => {
  console.log(`FAIL ${m}`);
  fails++;
};
const ok = (m) => console.log(`ok   ${m}`);
const FLAT = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const SENSITIVE = /(^|\/)(\.env$|.*\.(secret|pem)$|cospi\.db.*)/;
const INLINE_SECRET = /("(?:key|token|secret|apiKey|app_secret|webhook_secret)"\s*:\s*"(?!env:)[^"]{4,}")/;
const OVERLAY_OK = new Set(["skills", "hooks", "workflows", "config", "pi-extensions"]);
// templates#2:底座镜像文件(soul.md/AGENTS.md)入可写根面——镜像纪律见 AGENTS.md「底座镜像纪律」,diff 断言在本文件尾部。
const ROOT_FILES_OK = new Set([".env.example", "oauth.json", "otlp.json", "principals.json", "soul.md", "AGENTS.md"]);
const MINCORE = /^\d+\.\d+\.\d+$/;
const TARGETS = new Set(["local", "cf-workers"]);
const contracts = new Map();

const idx = JSON.parse(readFileSync(join(root, "templates.json"), "utf8"));
if (typeof idx.templates !== "object" || idx.templates === null) bad("templates.json 缺 templates 字段");
for (const [name, entry] of Object.entries(idx.templates ?? {})) {
  if (!FLAT.test(name)) bad(`索引名不合法: ${name}`);
  if (!entry.repo && !entry.url) bad(`${name}:repo|url 至少一个`);
  if (entry.subdir !== undefined) {
    const clean = String(entry.subdir).split("\\").join("/");
    if (!clean || clean.includes("..") || clean.startsWith("/")) bad(`${name}:subdir 不合法 ${entry.subdir}`);
  }
  const dir = join(root, entry.subdir ?? name);
  const tpl = join(dir, "template.json");
  if (!existsSync(tpl)) {
    bad(`${name}:缺 ${entry.subdir ?? name}/template.json`);
    continue;
  }
  const c = JSON.parse(readFileSync(tpl, "utf8"));
  if (c.version !== 1) bad(`${name}:template.json version 须为 1`);
  if (c.name !== name) bad(`${name}:契约 name 与索引名不一致(${c.name})`);
  contracts.set(name, c);
  // issue#1 声明面:target 形态 + 渠道/插件 transport 派生字段与 requires_host/min_core_version(词表封闭三项)。
  if (c.target !== undefined && !TARGETS.has(c.target)) bad(`${name}:target 只认 local|cf-workers(${c.target})`);
  const chanOf = (c.channelChoices ?? []).map((x) => (typeof x === "string" ? { name: x } : x));
  for (const ch of chanOf) {
    if (!TRANSPORTS.includes(ch.transport)) bad(`${name}:${ch.name} 缺 transport 派生字段(webhook|long-connection)`);
    if (!MINCORE.test(String(ch.min_core_version ?? ""))) bad(`${name}:${ch.name} 缺 min_core_version(x.y.z)`);
    if (!Array.isArray(ch.requires_host)) bad(`${name}:${ch.name} 缺 requires_host 声明(可为空数组,须显式)`);
    else {
      if (ch.requires_host.some((h) => !HOST_CAPABILITIES.includes(h))) bad(`${name}:${ch.name} requires_host 出封闭词表(${HOST_CAPABILITIES.join("/")})`);
      if (ch.transport === "long-connection" && !ch.requires_host.includes("long-connection")) bad(`${name}:${ch.name} long-connection 型须 requires_host 含 long-connection`);
    }
    if (ch.transport === "long-connection" && !String(ch.note ?? "").includes("桥接")) bad(`${name}:${ch.name} 长连接渠道 note 须标注「需外部桥接」`);
  }
  if ((c.target ?? "local") === "cf-workers" && chanOf.some((ch) => ch.transport === "long-connection")) bad(`${name}:cf-workers 目标长连接渠道不给选(声明面不得含 long-connection)`);
  for (const p of [...(c.plugins ?? []), ...(c.marketPlugins ?? [])]) {
    if (!Array.isArray(p.requires_host)) bad(`${name}:${p.name} 缺 requires_host 声明(可为空数组,须显式)`);
    else if (p.requires_host.some((h) => !HOST_CAPABILITIES.includes(h))) bad(`${name}:${p.name} requires_host 出封闭词表`);
    if (!MINCORE.test(String(p.min_core_version ?? ""))) bad(`${name}:${p.name} 缺 min_core_version(x.y.z)`);
  }
  for (const d of c.overlay ?? []) if (!OVERLAY_OK.has(String(d).replace(/\/$/, ""))) bad(`${name}:overlay 目录不在白名单 ${d}`);
  const declaredOverlay = new Set((c.overlay ?? []).map((d) => String(d).replace(/\/+$/, "")));
  const walk = (dir2, rel) => {
    for (const ent of readdirSync(join(dir2, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      if (r === "template.json") continue;
      if (ent.isDirectory()) {
        walk(dir2, r);
        continue;
      }
      const top = r.split("/")[0];
      const onFace = r.includes("/") ? declaredOverlay.has(top) && OVERLAY_OK.has(top) : ROOT_FILES_OK.has(r);
      if (!onFace) bad(`${name}:文件不在模板可叠加面 ${r}(顶层目录须声明进 overlay 且在白名单)`);
      if (SENSITIVE.test(r)) bad(`${name}:敏感文件不入模板 ${r}`);
      const text = readFileSync(join(dir2, r), "utf8");
      if (INLINE_SECRET.test(text)) bad(`${name}:内联明文密钥 ${r}`);
    }
  };
  walk(dir, "");
  ok(`${name}:契约/索引/安全面一致`);
}
if (Object.keys(idx.templates ?? {}).length === 0) bad("索引为空:至少收录 1 个模板");

// 锁版纪律(cospi#73):wrangler 钉版单一真源在此;cf-workers 部署文档里的 npx wrangler@ 必须同钉同版,
// `<精确版>` 占位符不许残留(主仓 package.json/lockfile 钉 4.172.1,两边同源)。
const WRANGLER = "4.172.1";
{
  const deployDoc = join(root, "cf-workers", "config", "cf-workers", "DEPLOY.md");
  if (!existsSync(deployDoc)) bad("cf-workers:缺 config/cf-workers/DEPLOY.md");
  else {
    const text = readFileSync(deployDoc, "utf8");
    if (text.includes("<精确版>")) bad("DEPLOY.md:wrangler 占位符 <精确版> 未落实为精确版本");
    const pins = [...text.matchAll(/npx wrangler@([^\s`]+)/g)].map((m) => m[1]);
    if (pins.length === 0) bad("DEPLOY.md:缺 npx wrangler@<精确版> 钉版命令");
    for (const p of pins) if (p !== WRANGLER) bad(`DEPLOY.md:wrangler 钉版不一致(${p} ≠ ${WRANGLER})`);
    ok(`wrangler 钉版一致:${WRANGLER}(${pins.length} 处)`);
  }
}

// ---- issue#1 生成期过滤口径断言(验收:选长连接渠道明确标注/拦截;跳过≠失败、绝不静默降级放行) ----
{
  const oncall = contracts.get("ops-oncall");
  if (oncall) {
    const full = filterForTarget(oncall, { target: "local", provides: [...HOST_CAPABILITIES] });
    const bare = filterForTarget(oncall, { target: "cf-workers", provides: [] });
    if (!full.channels.some((x) => x.name === "feishu")) bad("过滤口径:provides_host 全量下 feishu 应放行");
    const drop = bare.dropped.find((x) => x.name === "feishu");
    if (!drop) bad("过滤口径:非 Node(provides_host=空)下 feishu 须拦截");
    else if (!drop.reason.includes("需外部桥接")) bad("过滤口径:长连接拦截须标注「需外部桥接」");
  }
  for (const [n, c] of contracts) {
    const r = filterForTarget(c, { target: c.target ?? "local", provides: [] });
    const kept = [...r.channels, ...r.plugins, ...r.marketPlugins];
    if (kept.some((x) => (x.requires_host ?? []).length > 0)) bad(`${n}:过滤口径—非 Node 下不应放行带宿主需求的条目`);
    if (r.dropped.some((x) => !x.reason)) bad(`${n}:过滤口径—拦截必须显式标注(绝不静默降级)`);
  }
  ok("生成期过滤口径断言:长连接/本机入口按 provides_host 拦截且必带标注");
}
// issue#80:内置件声明面统一(webapp/console)——五类声明带齐 + 键口径(name 主键/module 落盘路径)。
for (const t of ["ops-oncall", "personal-plus", "cf-workers"]) {
  const c = JSON.parse(readFileSync(`${t}/template.json`, "utf8"));
  for (const name of ["webapp", "console"]) {
    const e = (c.plugins ?? []).find((x) => x.name === name);
    if (!e) { fails++; console.error(`FAIL ${t}: 缺 ${name} 声明条目`); continue; }
    if (!e.module) { fails++; console.error(`FAIL ${t}/${name}: 缺 module(键口径 name 主键 + 落盘路径)`); }
    if (!Array.isArray(e.requires_host)) { fails++; console.error(`FAIL ${t}/${name}: 缺 requires_host(edge-ok=[])`); }
    if (!e.min_core_version) { fails++; console.error(`FAIL ${t}/${name}: 缺 min_core_version`); }
    if (e.manifest_version !== 1) { fails++; console.error(`FAIL ${t}/${name}: manifest_version≠1`); }
  }
}
// ---- templates#2/env 声明纪律(marketplace#21 同款):desc 必填写人话、凭据类必 secret: true ----
const SECRET_NAME = /(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|AES_KEY|OAUTH|_AK$)/;
const DESC_FILLER = /^(env|environment)[ _-]?(var|variable)s?$|^env$|^环境变量$/i;
for (const [n, c] of contracts) {
  for (const v of c.envVars ?? []) {
    if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(v.name)) bad(`${n}:envVars.name 不合法 ${v.name}`);
    if (typeof v.desc !== "string" || !v.desc.trim() || DESC_FILLER.test(v.desc.trim()) || v.desc.trim() === v.name) bad(`${n}:envVars.${v.name} desc 必填写人话(禁废话/名字复读)`);
    if (v.secret !== undefined && typeof v.secret !== "boolean") bad(`${n}:envVars.${v.name} secret 只认布尔`);
    if (SECRET_NAME.test(v.name) && v.secret !== true) bad(`${n}:envVars.${v.name} 凭据类必标 secret: true(脱敏联动硬门)`);
    if (v.required !== undefined && typeof v.required !== "boolean") bad(`${n}:envVars.${v.name} required 只认布尔`);
    if (v.note !== undefined) bad(`${n}:envVars.${v.name} 用 desc 不用 note(marketplace#21 词表)`);
  }
}
ok("env 声明纪律(desc 人话/凭据类 secret 标记):marketplace#21 同款硬门");

// ---- templates#2 底座镜像断言(真相源=核心仓 packages/cli/builtin/templates/;差异仅限 workers 适配块) ----
{
  // 真相源=核心仓 packages/cli/templates(源码布局,运行时优先);packages/cli/builtin/templates=stage-builtin 发包暂存拷贝,兜底。
  const candidates = process.env.COSPI_REPO
    ? [join(process.env.COSPI_REPO, "packages", "cli", "templates"), join(process.env.COSPI_REPO, "packages", "cli", "builtin", "templates")]
    : [resolve(root, "..", "cospi", "packages", "cli", "templates"), resolve(root, "..", "cospi", "packages", "cli", "builtin", "templates")];
  const coreRoot = candidates.find((p) => existsSync(p)) ?? candidates[0];
  const stripWorkers = (t) => t.replace(/<!-- cospi:workers:start -->[\s\S]*?<!-- \/cospi:workers:end -->/g, "").trim();
  for (const f of ["soul.md", "AGENTS.md"]) {
    const mirror = join(root, "cf-workers", f);
    if (!existsSync(mirror)) {
      bad(`cf-workers:缺底座镜像 ${f}`);
      continue;
    }
    const text = readFileSync(mirror, "utf8");
    const starts = (text.match(/<!-- cospi:workers:start -->/g) ?? []).length;
    const ends = (text.match(/<!-- \/cospi:workers:end -->/g) ?? []).length;
    if (starts !== 1 || ends !== 1) bad(`cf-workers/${f}:workers 适配块标记不成对(start=${starts} end=${ends})`);
    const core = join(coreRoot, f);
    if (existsSync(core)) {
      if (stripWorkers(text) !== readFileSync(core, "utf8").trim()) bad(`cf-workers/${f}:与核心仓真相源不一致(差异仅限 workers 适配块)`);
      else ok(`cf-workers/${f}:底座镜像与真相源一致(差异仅限 workers 适配块)`);
    } else {
      ok(`cf-workers/${f}:workers 适配块标记成对(核心仓未检出,镜像 diff 跳过:${coreRoot})`);
    }
  }
}

// ---- cospi#111 四类能力位生成期口径断言(裁决真源 Discussion #102 v1.2/v1.2.1) ----
{
  const periodic = { name: "decision-archiver", permissions: ["cron", "effect"], requires_host: [], min_core_version: "0.3.0" };
  const discovery = { name: "agent-discovery", permissions: ["exec"], requires_host: ["local-process"], min_core_version: "0.3.0", note: "agent 发现:插件声明扫描规则,CLI 执行扫描登记注册表" };
  const mastra = { name: "triage-processor", permissions: ["submit"], requires_host: [], min_core_version: "0.3.0", note: "Mastra workflow 处理器" };
  const inbox = { name: "inbox-search", permissions: ["submit"], requires_host: [], min_core_version: "0.3.0" };
  const plan = filterForTarget(
    { version: 1, name: "synthetic", target: "cf-workers", plugins: [periodic, discovery, mastra, inbox] },
    { target: "cf-workers", provides: [] },
  );
  const per = plan.annotations.find((x) => x.name === "decision-archiver");
  if (!per || !per.note.includes("由外部调度触发")) bad("能力位口径:周期类(cf-workers)须降级标注「由外部调度触发」");
  const drop = plan.dropped.find((x) => x.name === "agent-discovery");
  if (!drop || !drop.reason.includes("ACP 网络注册")) bad("能力位口径:发现类拦截须带「cf-workers 形态只认 ACP 网络注册」指引");
  if (!plan.warnings.some((x) => x.name === "triage-processor")) bad("能力位口径:Mastra 处理器须警告不硬拦");
  if (!plan.plugins.some((x) => x.name === "triage-processor")) bad("能力位口径:Mastra 处理器不得被硬拦");
  if (!plan.plugins.some((x) => x.name === "inbox-search")) bad("能力位口径:Inbox 全文搜索=可选能力位零闸");
  ok("四类能力位生成期口径:周期降级标注/发现拦截带指引/Mastra 警告不硬拦/Inbox 零闸");
}
console.log(fails ? `check: ${fails} 处失败` : "check: templates.json 与模板契约一致 ✓");
if (fails) process.exit(1);
