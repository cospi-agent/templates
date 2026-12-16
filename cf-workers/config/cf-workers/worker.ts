// cf-workers 变体入口(issue#1 / cospi#76 分期 2):fetch(Request) => Response。
// workers 形态红线:零 node:fs / node:child_process / node:sqlite / node:http 硬依赖;唯一 node: 面 =
// node:crypto(内容寻址,同 core stores.ts)。状态面全走缝:DO SQLite(COSPI_DO)+ R2(COSPI_OBJECTS)。
// 概念面不变(五词主链):Trigger → Ticket → Assignment → Stage → Effects;落账 usage_ledger(表镜像
// @cospi/core schema.ts);会话走 SessionStore 五件套 + 检查点(钉开跑版本);部署走 validate → prepare
// → activate(deploy.ts 状态机语义,失败自动 re-activate 上一版)。Git 不进运行时语义(DESIGN §13)。
import type { DeployStages, DeployInput, ActivationRecord } from "@cospi/core";
import {
  DoSqliteDriver,
  DoVersionStore,
  DoDeployStore,
  DoSessionStore,
  R2ContentProvider,
  contentDigest,
  fetchVerified,
  initDataPlane,
  rowOf,
  rowsOf,
  type DoStorage,
  type R2BucketLike,
  type SqliteDriver,
} from "./stores.ts";

interface DoId {
  toString(): string;
}
interface DoNamespace {
  idFromName(name: string): DoId;
  get(id: DoId): CospiStateRpc;
}
interface Env {
  COSPI_DO: DoNamespace;
  COSPI_OBJECTS: R2BucketLike;
  /** 接入令牌(Wrangler secret;鉴权面:Authorization: Bearer <token>)。 */
  COSPI_TOKEN: string;
  /** 模型上游(OpenAI 兼容 chat/completions)。 */
  COSPI_MODEL_URL: string;
  COSPI_MODEL_KEY: string;
  COSPI_MODEL_ID: string;
}
type CospiStateRpc = Pick<CospiState, "trigger" | "chat" | "events" | "putVersion" | "deploy" | "usage">;

interface EventRow {
  seq: number;
  type: string;
  subject: string | null;
  data: unknown;
  ts: string;
}

const sleep = (ms: number): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
};

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** DO 单例状态面:数据面 + 版本/部署/会话三个 store 全在其 SQLite 里(storage.sql = 同步缝)。 */
export class CospiState {
  private readonly db: SqliteDriver;
  private readonly versions: DoVersionStore;
  private readonly deploys: DoDeployStore;
  private readonly sessions: DoSessionStore;
  private readonly objects: R2ContentProvider;
  private readonly env: Env;

  constructor(state: { storage: DoStorage }, env: Env) {
    this.db = new DoSqliteDriver(state.storage);
    initDataPlane(this.db);
    this.versions = new DoVersionStore(this.db);
    this.deploys = new DoDeployStore(this.db);
    this.sessions = new DoSessionStore(this.db);
    this.objects = new R2ContentProvider(env.COSPI_OBJECTS);
    this.env = env;
  }

  /** 建单:Trigger(原消息)→ Ticket(stage=open)。 */
  trigger(input: { text: string; channel?: string; sender?: string }): { ticket: string; stage: string } {
    const id = crypto.randomUUID();
    const ts = new Date().toISOString();
    const channel = input.channel ?? "api";
    const sender = input.sender ?? "api";
    this.db.prepare("INSERT INTO trigger_msg(id, ts, source, channel, sender, text) VALUES(?,?,?,?,?,?)").run(id, ts, "api", channel, sender, input.text);
    const ticket = `t-${id.slice(0, 8)}`;
    this.db
      .prepare("INSERT INTO ticket(id, created_ts, updated_ts, stage, title, brief, user, channel, origin_trigger, model_alias) VALUES(?,?,?,?,?,?,?,?,?,?)")
      .run(ticket, ts, ts, "open", input.text.slice(0, 80), input.text, sender, channel, id, "worker");
    this.emit("ticket.opened", ticket, { text: input.text });
    return { ticket, stage: "open" };
  }

  /** 调模型 + 落账:Assignment(会话五件套钉版本)→ 上游模型 → usage_ledger → 报告落票(stage=ready)。 */
  async chat(input: { text: string; ticket?: string; user?: string; model?: string }): Promise<{ ticket: string; assignment: string; reply: string; usage_id: number }> {
    const ticket = input.ticket ?? this.trigger({ text: input.text, sender: input.user }).ticket;
    const assignment = crypto.randomUUID();
    const ts = new Date().toISOString();
    const model = input.model ?? this.env.COSPI_MODEL_ID;
    const assets = this.versions.latest() ?? "(none)";
    const generation = this.sessions.open(assignment, { assets, model, tools: { route: "chat" } });
    this.sessions.append(assignment, generation, { kind: "message", payload: { role: "user", text: input.text } });
    this.db.prepare("UPDATE ticket SET stage='working', updated_ts=? WHERE id=?").run(ts, ticket);
    this.emit("stage.changed", ticket, { stage: "working", assignment });

    const t0 = Date.now();
    const upstream = await fetch(`${this.env.COSPI_MODEL_URL.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.env.COSPI_MODEL_KEY}` },
      body: JSON.stringify({ model, messages: [{ role: "user", content: input.text }] }),
      signal: AbortSignal.timeout(60_000),
    });
    const latency = Date.now() - t0;

    // 上游回包边界(网络数据):逐字段 in/typeof 收窄,不整包断言。
    let reply = "";
    let promptTokens: number | null = null;
    let completionTokens: number | null = null;
    const raw: unknown = await upstream.json();
    if (raw && typeof raw === "object") {
      if ("usage" in raw && raw.usage && typeof raw.usage === "object") {
        if ("prompt_tokens" in raw.usage && typeof raw.usage.prompt_tokens === "number") promptTokens = raw.usage.prompt_tokens;
        if ("completion_tokens" in raw.usage && typeof raw.usage.completion_tokens === "number") completionTokens = raw.usage.completion_tokens;
      }
      if ("choices" in raw && Array.isArray(raw.choices)) {
        const first: unknown = raw.choices[0];
        if (first && typeof first === "object" && "message" in first && first.message && typeof first.message === "object" && "content" in first.message && typeof first.message.content === "string") {
          reply = first.message.content;
        }
      }
    }
    this.sessions.append(assignment, generation, { kind: "tool", payload: { model, reply } });

    // 落账(usage_ledger,表真相源 @cospi/core schema.ts)
    this.db
      .prepare(
        `INSERT INTO usage_ledger(gw_request_id, ts, user, channel, purpose, ticket, assignment, provider, model_id, model_class, tokens_in, tokens_out, transport, status, latency_ms, http_status, cost, basis)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        crypto.randomUUID(),
        ts,
        input.user ?? "api",
        "api",
        "chat",
        ticket,
        assignment,
        "openai-compatible",
        model,
        "chat",
        promptTokens,
        completionTokens,
        "http",
        upstream.ok ? "ok" : "error",
        latency,
        upstream.status,
        0,
        "settled",
      );
    const maxRow = rowOf(this.db.prepare("SELECT MAX(id) AS max FROM usage_ledger").get());
    const usageId = maxRow && typeof maxRow.max === "number" ? maxRow.max : 0;

    this.sessions.checkpoint(assignment, generation, { assets, model, tools: { route: "chat" } });
    this.db.prepare("UPDATE ticket SET stage='ready', report=?, report_ts=?, updated_ts=? WHERE id=?").run(reply, ts, ts, ticket);
    this.emit("stage.changed", ticket, { stage: "ready", assignment });
    return { ticket, assignment, reply, usage_id: usageId };
  }

  /** 事件面(Effects 侧的状态推送源;游标续传,跨隔离面轮询消费)。 */
  events(after: number): EventRow[] {
    const out: EventRow[] = [];
    for (const r of rowsOf(this.db.prepare("SELECT * FROM domain_events WHERE id>? ORDER BY id LIMIT 50").all(after))) {
      out.push({ seq: Number(r.id), type: String(r.type), subject: r.subject == null ? null : String(r.subject), data: r.data == null ? null : JSON.parse(String(r.data)), ts: String(r.ts) });
    }
    return out;
  }

  /** 版本对象入库(第一层):blob 内容寻址 + manifest 父链;blob 同步镜像 R2 对象库。 */
  async putVersion(input: { entries: { path: string; content: string }[]; author: string; reason: string }): Promise<{ digest: string }> {
    const entries = [];
    for (const e of input.entries) {
      const digest = this.versions.putBlob(e.content);
      await this.objects.put(digest, e.content);
      entries.push({ path: e.path, digest, size: new TextEncoder().encode(e.content).length });
    }
    const parent = this.versions.latest();
    const digest = this.versions.putManifest({
      ...(parent ? { parent } : {}),
      author: input.author,
      reason: input.reason,
      entries,
      ts: new Date().toISOString(),
    });
    return { digest };
  }

  /** 部署(第二层):validate → prepare → activate;失败记 failed 并 re-activate 上一版(回滚 ≠ 撤销已发副作用)。 */
  async deploy(input: DeployInput): Promise<ActivationRecord> {
    const provider = this.objects;
    const versions = this.versions;
    const stages: DeployStages = {
      validate: (i) => (versions.getManifest(i.assets) ? null : `资产版本缺失:${i.assets}`),
      prepare: async (i) => {
        const manifest = versions.getManifest(i.assets);
        if (!manifest) return `资产版本缺失:${i.assets}`;
        for (const e of manifest.entries) {
          try {
            await fetchVerified(provider, e.digest); // fetch(digest) → verify(hash) → materialize(取用协议两步)
          } catch (err) {
            return String(err);
          }
        }
        return null;
      },
      activate: () => null,
    };
    const prev = this.deploys.active();
    const rec: ActivationRecord = {
      id: crypto.randomUUID(),
      assets: input.assets,
      components: input.components,
      config: input.config,
      status: "validated",
      ...(prev ? { prev: prev.id } : {}),
      ts: new Date().toISOString(),
    };
    const fail = async (stage: string, reason: string): Promise<never> => {
      rec.status = "failed";
      rec.error = `${stage}: ${reason}`;
      this.deploys.put(rec);
      if (prev) {
        const back = await stages.activate({ assets: prev.assets, components: prev.components, config: prev.config });
        rec.error += back ? `;回滚亦失败(${back}),按 cospi restore 人工收口` : `;已 re-activate 上一版 ${prev.id}`;
        this.deploys.put(rec);
      }
      throw new Error(rec.error);
    };
    const v = await stages.validate(input);
    if (v) return fail("validate", v);
    const p = await stages.prepare(input);
    if (p) return fail("prepare", p);
    rec.status = "prepared";
    this.deploys.put(rec);
    const a = await stages.activate(input);
    if (a) return fail("activate", a);
    rec.status = "activated";
    rec.ts = new Date().toISOString();
    this.deploys.put(rec);
    return rec;
  }

  /** 落账查询面(usage_ledger)。 */
  usage(): Record<string, unknown>[] {
    return rowsOf(this.db.prepare("SELECT id, ts, user, purpose, ticket, assignment, model_id, tokens_in, tokens_out, latency_ms, status, basis FROM usage_ledger ORDER BY id DESC LIMIT 20").all());
  }

  private emit(type: string, subject: string, data: unknown): void {
    this.db.prepare("INSERT INTO domain_events(ts, type, subject, data) VALUES(?,?,?,?)").run(new Date().toISOString(), type, subject, JSON.stringify(data));
  }
}

function authorized(request: Request, env: Env): boolean {
  return request.headers.get("authorization") === `Bearer ${env.COSPI_TOKEN}`;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/healthz") return json({ ok: true, form: "cf-workers", provides_host: [] });
    if (!authorized(request, env)) return json({ error: "unauthorized" }, 401);
    const state = env.COSPI_DO.get(env.COSPI_DO.idFromName("main"));

    if (request.method === "POST" && url.pathname === "/api/triggers") {
      const body: unknown = await request.json();
      if (!body || typeof body !== "object" || !("text" in body) || typeof body.text !== "string") return json({ error: "bad request:text 必填" }, 400);
      return json(
        state.trigger({
          text: body.text,
          channel: "channel" in body && typeof body.channel === "string" ? body.channel : undefined,
          sender: "sender" in body && typeof body.sender === "string" ? body.sender : undefined,
        }),
      );
    }
    if (request.method === "POST" && url.pathname === "/api/chat") {
      const body: unknown = await request.json();
      if (!body || typeof body !== "object" || !("text" in body) || typeof body.text !== "string") return json({ error: "bad request:text 必填" }, 400);
      return json(
        await state.chat({
          text: body.text,
          ticket: "ticket" in body && typeof body.ticket === "string" ? body.ticket : undefined,
          user: "user" in body && typeof body.user === "string" ? body.user : undefined,
          model: "model" in body && typeof body.model === "string" ? body.model : undefined,
        }),
      );
    }
    if (request.method === "POST" && url.pathname === "/api/versions") {
      const body: unknown = await request.json();
      const entries: { path: string; content: string }[] = [];
      if (body && typeof body === "object" && "entries" in body && Array.isArray(body.entries)) {
        for (const e of body.entries) {
          if (e && typeof e === "object" && "path" in e && "content" in e && typeof e.path === "string" && typeof e.content === "string") {
            entries.push({ path: e.path, content: e.content });
          }
        }
      }
      if (!body || typeof body !== "object" || !("author" in body) || typeof body.author !== "string" || !("reason" in body) || typeof body.reason !== "string") {
        return json({ error: "bad request:author/reason 必填" }, 400);
      }
      return json(await state.putVersion({ entries, author: body.author, reason: body.reason }));
    }
    if (request.method === "POST" && url.pathname === "/api/deploy") {
      const body: unknown = await request.json();
      if (!body || typeof body !== "object" || !("assets" in body) || typeof body.assets !== "string") return json({ error: "bad request:assets 必填" }, 400);
      const components: Record<string, string> = {};
      if ("components" in body && body.components && typeof body.components === "object") {
        for (const [k, val] of Object.entries(body.components)) if (typeof val === "string") components[k] = val;
      }
      const input: DeployInput = {
        assets: body.assets,
        components,
        config: "config" in body && typeof body.config === "string" ? body.config : contentDigest(JSON.stringify(components)),
      };
      try {
        return json(await state.deploy(input));
      } catch (err) {
        return json({ error: String(err) }, 400);
      }
    }
    if (request.method === "GET" && url.pathname === "/api/usage") return json(state.usage());
    if (request.method === "GET" && url.pathname === "/api/events") {
      // 状态推送:SSE(Workers 流式、无 DO 依赖;WebSocket Hibernation 变体后置——issue#1 客户端面拍板)
      let cursor = Number(url.searchParams.get("since") ?? 0);
      let closed = false;
      const enc = new TextEncoder();
      const stream = new ReadableStream({
        async start(controller) {
          controller.enqueue(enc.encode("retry: 3000\n\n"));
          while (!closed) {
            for (const e of await state.events(cursor)) {
              cursor = e.seq;
              controller.enqueue(enc.encode(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`));
            }
            await sleep(1000);
          }
        },
        cancel() {
          closed = true;
        },
      });
      return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
    }
    return json({ error: "not found" }, 404);
  },
};
