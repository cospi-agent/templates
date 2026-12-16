// issue#57 索引与模板同步守卫:校验 templates.json 索引 ↔ 各模板 template.json 契约,零依赖(node 直跑)。
// 规则:索引名扁平合法;条目 repo|url 至少一个,ref/subdir 无穿越;模板 version=1、name 一致、overlay 白名单、无敏感文件、无明文密钥特征。
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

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
const ROOT_FILES_OK = new Set([".env.example", "oauth.json", "otlp.json", "principals.json"]);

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
  for (const d of c.overlay ?? []) if (!OVERLAY_OK.has(String(d).replace(/\/$/, ""))) bad(`${name}:overlay 目录不在白名单 ${d}`);
  const walk = (dir2, rel) => {
    for (const ent of readdirSync(join(dir2, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      if (r === "template.json") continue;
      if (ent.isDirectory()) {
        walk(dir2, r);
        continue;
      }
      const top = r.split("/")[0];
      if (r.includes("/") ? !OVERLAY_OK.has(top) : !ROOT_FILES_OK.has(r)) bad(`${name}:文件不在模板可叠加面 ${r}`);
      if (SENSITIVE.test(r)) bad(`${name}:敏感文件不入模板 ${r}`);
      const text = readFileSync(join(dir2, r), "utf8");
      if (INLINE_SECRET.test(text)) bad(`${name}:内联明文密钥 ${r}`);
    }
  };
  walk(dir, "");
  ok(`${name}:契约/索引/安全面一致`);
}
if (Object.keys(idx.templates ?? {}).length === 0) bad("索引为空:至少收录 1 个模板");
console.log(fails ? `check: ${fails} 处失败` : "check: templates.json 与模板契约一致 ✓");
if (fails) process.exit(1);
