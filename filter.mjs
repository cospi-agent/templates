// 生成期渠道/插件过滤口径(issue#1;消费主仓 cospi#75 §3.1 provides_host 检测与装载闸语义)。
// 目标形态 target(local | cf-workers)× provides_host(词表封闭三项;非 Node 运行时=空)。
// 本文件是「生成期过滤」规则的单一真源(check.mjs 以它做测试断言);语义与主仓 hostGateReason 对齐:
// 不满足=显式跳过+标注(跳过≠失败),绝不静默降级放行。min_core_version 不在生成期裁决——生成面锁最新精确版,
// min_core_version 由装载闸(运行时 hostGateReason)兜底,声明面形状由 check.mjs 校验。
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** 宿主能力词表(封闭,同主仓 packages/plugin/src/index.ts HOST_CAPABILITIES;不另立机制)。 */
export const HOST_CAPABILITIES = ["long-connection", "local-process", "stdio"];
/** 渠道 transport 派生字段(仅两项;long-connection 项的派生,展示/过滤用,不入词表)。 */
export const TRANSPORTS = ["webhook", "long-connection"];
/** cospi#111 登记口径短语(裁决真源 Discussion #102 v1.2/v1.2.1;与主仓 tools/capability-registration-test.mjs 同源,全链零拼写漂移)。 */
export const PERIODIC_NOTE = "由外部调度触发(Event 源:CF Cron Triggers 打入,见 DEPLOY.md)";
export const MASTRA_WARN = "Mastra 处理器(runtime 能力位):基座兼容风险,装载期警告不硬拦";

/** 宿主能力检测(镜像主仓 detectHostCapabilities):Node 常驻宿主=长连接/子进程/stdio 全量;非 Node=空。 */
export function detectHostCapabilities() {
  if (typeof process !== "object" || typeof process.versions?.node !== "string") return [];
  const out = ["long-connection", "local-process"];
  if (process.stdin && process.stdout) out.push("stdio");
  return out;
}

/** 目标形态 → provides_host:cf-workers=非 Node 运行时恒空(检测面是部署目标,生成机器是 Node 不算数)。 */
export function providesForTarget(target) {
  return target === "cf-workers" ? [] : detectHostCapabilities();
}

/** 装载闸拒因(对齐主仓 hostGateReason 措辞);long-connection 型另标「需外部桥接」。null=放行。 */
export function gateReason(entry, provides, transport) {
  const requires = entry.requires_host ?? [];
  const missing = requires.filter((c) => !provides.includes(c));
  if (missing.length === 0) return null;
  const base = `缺宿主能力 ${missing.join("/")}(${requires.join(",")} ⊄ provides_host=${provides.join(",") || "无"})`;
  // cospi#111:agent 发现类(note 标注「发现」)= requires_host 登记;拦截带 ACP 网络注册指引(core/daemon 永不扫描)。
  const acp = String(entry.note ?? "").includes("发现") ? ";cf-workers 形态只认 ACP 网络注册(agent 发现=插件声明扫描规则、CLI 执行扫描登记注册表)" : "";
  return transport === "long-connection"
    ? `需外部桥接(常驻桥接进程持长连接,经 RemoteChannelAdapter 契约对接核心 ingest/出站):${base}`
    : base + acp;
}

/**
 * 生成期过滤:契约 × 目标形态 × provides_host → 可生成面 + 拦截面(全带显式理由)。
 * 渠道过滤只认声明面 requires_host(transport=long-connection 必带);插件同闸。
 */
export function filterForTarget(contract, opts = {}) {
  const target = opts.target ?? contract.target ?? "local";
  const provides = opts.provides ?? providesForTarget(target);
  const dropped = [];
  const pick = (entries, kind) => {
    const keep = [];
    for (const raw of entries ?? []) {
      const e = typeof raw === "string" ? { name: raw } : raw;
      const reason = gateReason(e, provides, kind === "channel" ? e.transport : undefined);
      if (reason) dropped.push({ name: e.name, kind, reason });
      else keep.push(e);
    }
    return keep;
  };
  const plan = {
    target,
    provides,
    channels: pick(contract.channelChoices, "channel"),
    plugins: pick(contract.plugins, "plugin"),
    marketPlugins: pick(contract.marketPlugins, "marketPlugin"),
    dropped,
    annotations: [],
    warnings: [],
  };
  // cospi#111 四类能力位生成期口径(零新机制,全按既有声明面表达):
  //  周期任务类(permissions 含 cron)= 外部调度 Event 源——cf-workers 无常驻调度,降级标注「由外部调度触发」;
  //  Mastra 处理器(note 标注「Mastra」)= runtime 能力位——放行 + 装载期警告不硬拦;Inbox 全文搜索 = 可选能力位,零闸。
  for (const [kind, list] of [["channel", plan.channels], ["plugin", plan.plugins], ["marketPlugin", plan.marketPlugins]]) {
    for (const e of list) {
      if (target === "cf-workers" && (e.permissions ?? []).includes("cron")) plan.annotations.push({ name: e.name, kind, note: PERIODIC_NOTE });
      if (String(e.note ?? "").includes("Mastra")) plan.warnings.push({ name: e.name, kind, note: MASTRA_WARN });
    }
  }
  return plan;
}

// ---- CLI 参考面:node filter.mjs <模板名|template.json 路径> [--target local|cf-workers] [--channels a,b] ----
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const flag = (k) => {
    const i = args.indexOf(k);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith("--")) {
      i++;
      continue;
    }
    positional.push(args[i]);
  }
  const spec = positional[0];
  if (!spec) {
    console.error("usage: node filter.mjs <模板名|template.json 路径> [--target local|cf-workers] [--channels a,b]");
    process.exit(2);
  }
  const path = spec.endsWith(".json") ? resolve(spec) : resolve(import.meta.dirname, spec, "template.json");
  const contract = JSON.parse(readFileSync(path, "utf8"));
  const target = flag("--target") ?? contract.target ?? "local";
  const picked = flag("--channels")?.split(",").map((s) => s.trim()).filter(Boolean);
  const scoped = picked ? { ...contract, channelChoices: (contract.channelChoices ?? []).filter((c) => picked.includes(typeof c === "string" ? c : c.name)) } : contract;
  const plan = filterForTarget(scoped, { target });
  console.log(`target: ${plan.target}  provides_host: ${plan.provides.join(",") || "(空)"}`);
  for (const [label, list] of [["渠道", plan.channels], ["插件", plan.plugins], ["市场插件", plan.marketPlugins]]) {
    for (const e of list) console.log(`放行  ${label} ${e.name}${e.transport ? `(${e.transport})` : ""}`);
  }
  for (const d of plan.dropped) console.log(`拦截  ${d.kind} ${d.name} — ${d.reason}`);
}
