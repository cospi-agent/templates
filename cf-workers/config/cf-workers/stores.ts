// cf-workers 状态缝(issue#1):@cospi/core stores.ts/deploy.ts 接口族的 DO SQLite / R2 实现面。
// 契约消费:import type 零运行时拉入(结构实现)。@cospi/core 现行导出面是整桶(node:fs/node:sqlite
// 静态在内),workers 侧按接口族结构消费;core 出纯面 subpath 导出后可原样换真 import,形状零变。
// workers 形态红线:零 node:fs / node:child_process / node:sqlite / node:http;唯一 node: 面 =
// node:crypto(内容寻址 sha256,与 core stores.ts 同口径,nodejs_compat 提供)。
// 实现可插拔(DESIGN §13):DO SQLite = 同步状态缝;R2/KV = 对象库 provider;Git 不进运行时语义。
import { createHash } from "node:crypto";
import type {
  ActivationRecord,
  AssetEntry,
  AssetVersionManifest,
  ContentProvider,
  DeployStore,
  SessionCheckpoint,
  SessionEvent,
  SessionStore,
  SqliteDriver,
  SqliteStmt,
  SqlParam,
  VersionStore,
} from "@cospi/core";

// ---- Durable Object / R2 窄结构(不引 @cloudflare/workers-types:package.json 是底座保护文件,devDep 进不去) ----
export interface SqlStorageCursor {
  toArray(): Record<string, unknown>[];
  raw(): unknown[][];
}
export interface SqlStorage {
  exec(sql: string, ...bindings: SqlParam[]): SqlStorageCursor;
}
export interface DoStorage {
  sql: SqlStorage;
}
export interface R2ObjectLike {
  arrayBuffer(): Promise<ArrayBuffer>;
}
export interface R2BucketLike {
  get(key: string): Promise<R2ObjectLike | null>;
  put(key: string, value: Uint8Array | string): Promise<unknown>;
}

// ---- 行面窄化(驱动 get/all 回 unknown 的唯一收口点;字段读取再按 in/typeof 逐个收窄) ----
export function rowOf(res: unknown): Record<string, unknown> | undefined {
  return res && typeof res === "object" ? (res as Record<string, unknown>) : undefined;
}
export function rowsOf(res: unknown): Record<string, unknown>[] {
  return Array.isArray(res) ? res.filter((r): r is Record<string, unknown> => !!r && typeof r === "object") : [];
}

// ---- 内容取用协议(fetch(digest) → verify(hash) → materialize;镜像 core stores.ts 纯函数语义) ----
export function contentDigest(content: Uint8Array | string): string {
  return createHash("sha256").update(content).digest("hex");
}

export function verifyContent(digest: string, content: Uint8Array | string): boolean {
  return contentDigest(content) === digest;
}

// ---- DO SQLite 驱动缝(core db.ts SqliteDriver 同构:exec/prepare/close 同步面,storage.sql 直注) ----
export class DoSqliteDriver implements SqliteDriver {
  private readonly sql: SqlStorage;
  constructor(storage: DoStorage) {
    this.sql = storage.sql;
  }
  exec(sql: string): unknown {
    return this.sql.exec(sql);
  }
  prepare(sql: string): SqliteStmt {
    const sqlApi = this.sql;
    let arrays = false;
    return {
      run: (...params: SqlParam[]) => sqlApi.exec(sql, ...params),
      get: (...params: SqlParam[]) => sqlApi.exec(sql, ...params).toArray()[0],
      all: (...params: SqlParam[]) => {
        const cur = sqlApi.exec(sql, ...params);
        return arrays ? cur.raw() : cur.toArray();
      },
      setReturnArrays: (toggle: boolean) => {
        arrays = toggle;
      },
    };
  }
  close(): void {
    /* DO storage 生命周期归运行时 */
  }
}

/** 同步 ContentProvider 适配(VersionStore.getBlob + sha256 验 hash;Git 对象库自验,本缝走 sha256)。 */
export function providerFrom(store: VersionStore): ContentProvider {
  return { fetch: (digest: string) => store.getBlob(digest), verify: verifyContent };
}

export type { SqliteDriver, SqliteStmt, SqlParam } from "@cospi/core";

// ---- 第一层:版本对象存储(DO SQLite 形态;digest 派生与 core MemVersionStore 逐字节同口径) ----
export class DoVersionStore implements VersionStore {
  private readonly db: SqliteDriver;
  constructor(db: SqliteDriver) {
    this.db = db;
    db.exec("CREATE TABLE IF NOT EXISTS vs_blob(digest TEXT PRIMARY KEY, content BLOB NOT NULL)");
    db.exec("CREATE TABLE IF NOT EXISTS vs_manifest(digest TEXT PRIMARY KEY, body TEXT NOT NULL)");
    db.exec("CREATE TABLE IF NOT EXISTS vs_head(id INTEGER PRIMARY KEY CHECK(id=1), digest TEXT NOT NULL)");
  }
  putBlob(content: Uint8Array | string): string {
    const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
    const digest = contentDigest(bytes);
    this.db.prepare("INSERT OR REPLACE INTO vs_blob(digest, content) VALUES(?,?)").run(digest, bytes);
    return digest;
  }
  getBlob(digest: string): Uint8Array | null {
    const r = rowOf(this.db.prepare("SELECT content FROM vs_blob WHERE digest=?").get(digest));
    const c: unknown = r?.content ?? null;
    if (c instanceof Uint8Array) return c;
    if (c instanceof ArrayBuffer) return new Uint8Array(c);
    return null;
  }
  putManifest(m: Omit<AssetVersionManifest, "digest">): string {
    const entries: AssetEntry[] = [...m.entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const digest = contentDigest(JSON.stringify({ parent: m.parent ?? null, author: m.author, reason: m.reason, entries, diff: m.diff ?? null }));
    this.db.prepare("INSERT OR REPLACE INTO vs_manifest(digest, body) VALUES(?,?)").run(digest, JSON.stringify({ ...m, entries, digest }));
    this.db.prepare("INSERT OR REPLACE INTO vs_head(id, digest) VALUES(1,?)").run(digest);
    return digest;
  }
  getManifest(digest: string): AssetVersionManifest | null {
    const r = rowOf(this.db.prepare("SELECT body FROM vs_manifest WHERE digest=?").get(digest));
    return r && typeof r.body === "string" ? (JSON.parse(r.body) as AssetVersionManifest) : null;
  }
  latest(): string | null {
    const r = rowOf(this.db.prepare("SELECT digest FROM vs_head WHERE id=1").get());
    return r && typeof r.digest === "string" ? r.digest : null;
  }
}

// ---- 第二层:部署激活链(deploy_history DDL 镜像 core stores.ts;回滚=re-activate 上一版) ----
export class DoDeployStore implements DeployStore {
  private readonly db: SqliteDriver;
  constructor(db: SqliteDriver) {
    this.db = db;
    db.exec(
      `CREATE TABLE IF NOT EXISTS deploy_history(
        id TEXT PRIMARY KEY, assets TEXT NOT NULL, components TEXT NOT NULL, config TEXT NOT NULL,
        status TEXT NOT NULL, prev TEXT, ts TEXT NOT NULL, error TEXT
      )`,
    );
  }
  active(): ActivationRecord | null {
    const r = rowOf(this.db.prepare("SELECT * FROM deploy_history WHERE status='activated' ORDER BY ts DESC LIMIT 1").get());
    return r ? toActivation(r) : null;
  }
  get(id: string): ActivationRecord | null {
    const r = rowOf(this.db.prepare("SELECT * FROM deploy_history WHERE id=?").get(id));
    return r ? toActivation(r) : null;
  }
  put(rec: ActivationRecord): void {
    this.db
      .prepare("INSERT OR REPLACE INTO deploy_history(id, assets, components, config, status, prev, ts, error) VALUES(?,?,?,?,?,?,?,?)")
      .run(rec.id, rec.assets, JSON.stringify(rec.components), rec.config, rec.status, rec.prev ?? null, rec.ts, rec.error ?? null);
  }
  history(limit = 20): ActivationRecord[] {
    return rowsOf(this.db.prepare("SELECT * FROM deploy_history ORDER BY ts DESC LIMIT ?").all(limit)).map(toActivation);
  }
}

function toActivation(row: Record<string, unknown>): ActivationRecord {
  return {
    id: String(row.id),
    assets: String(row.assets),
    components: JSON.parse(String(row.components)) as Record<string, string>,
    config: String(row.config),
    status: String(row.status) as ActivationRecord["status"],
    ...(row.prev ? { prev: String(row.prev) } : {}),
    ts: String(row.ts),
    ...(row.error ? { error: String(row.error) } : {}),
  };
}

// ---- 第四层:会话(五件套 + 恢复检查点;执行代次防双写,session DDL 镜像 core stores.ts) ----
export class DoSessionStore implements SessionStore {
  private readonly db: SqliteDriver;
  constructor(db: SqliteDriver) {
    this.db = db;
    db.exec(
      `CREATE TABLE IF NOT EXISTS session_meta(
        assignment TEXT PRIMARY KEY, assets TEXT NOT NULL, model TEXT NOT NULL, tools TEXT NOT NULL,
        generation INTEGER NOT NULL, checkpoint TEXT, ts TEXT NOT NULL
      )`,
    );
    db.exec(
      `CREATE TABLE IF NOT EXISTS session_event(
        assignment TEXT NOT NULL, seq INTEGER NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL, ts TEXT NOT NULL,
        PRIMARY KEY(assignment, seq)
      )`,
    );
  }
  open(assignment: string, meta: { assets: string; model: string; tools: unknown }): number {
    const r = rowOf(this.db.prepare("SELECT generation FROM session_meta WHERE assignment=?").get(assignment));
    const generation = (r && typeof r.generation === "number" ? r.generation : 0) + 1;
    this.db
      .prepare("INSERT OR REPLACE INTO session_meta(assignment, assets, model, tools, generation, checkpoint, ts) VALUES(?,?,?,?,?,?,?)")
      .run(assignment, meta.assets, meta.model, JSON.stringify(meta.tools), generation, null, new Date().toISOString());
    return generation;
  }
  append(assignment: string, generation: number, e: { kind: "message" | "tool"; payload: unknown }): void {
    this.assertGeneration(assignment, generation);
    const r = rowOf(this.db.prepare("SELECT MAX(seq) AS max FROM session_event WHERE assignment=?").get(assignment));
    const seq = (r && typeof r.max === "number" ? r.max : 0) + 1;
    this.db
      .prepare("INSERT INTO session_event(assignment, seq, kind, payload, ts) VALUES(?,?,?,?,?)")
      .run(assignment, seq, e.kind, JSON.stringify(e.payload), new Date().toISOString());
  }
  events(assignment: string): SessionEvent[] {
    return rowsOf(this.db.prepare("SELECT * FROM session_event WHERE assignment=? ORDER BY seq").all(assignment)).map((r) => ({
      seq: Number(r.seq),
      kind: String(r.kind) as SessionEvent["kind"],
      payload: JSON.parse(String(r.payload)),
      ts: String(r.ts),
    }));
  }
  checkpoint(assignment: string, generation: number, c: { assets: string; model: string; tools: unknown }): void {
    this.assertGeneration(assignment, generation);
    this.db
      .prepare("UPDATE session_meta SET assets=?, model=?, tools=?, checkpoint=?, ts=? WHERE assignment=? AND generation=?")
      .run(c.assets, c.model, JSON.stringify(c.tools), new Date().toISOString(), new Date().toISOString(), assignment, generation);
  }
  restore(assignment: string): SessionCheckpoint | null {
    const r = rowOf(this.db.prepare("SELECT * FROM session_meta WHERE assignment=? AND checkpoint IS NOT NULL").get(assignment));
    if (!r) return null;
    return {
      assets: String(r.assets),
      model: String(r.model),
      tools: JSON.parse(String(r.tools)),
      generation: Number(r.generation),
      ts: String(r.checkpoint),
    };
  }

  /** 执行代次闸(防双写):过期代次的写入一律拒——同 core 语义,租约回收后旧进程迟到写不进。 */
  private assertGeneration(assignment: string, generation: number): void {
    const r = rowOf(this.db.prepare("SELECT generation FROM session_meta WHERE assignment=?").get(assignment));
    const gen = r && typeof r.generation === "number" ? r.generation : undefined;
    if (gen === undefined) throw new Error(`会话未开:${assignment}`);
    if (gen !== generation) throw new Error(`执行代次过期:${assignment} 当前 ${gen},写入携 ${generation}(会话防双写)`);
  }
}

// ---- 对象库 provider(R2;KV 可换):fetch(digest) → verify(hash) 两步协议同型,R2 面异步 ----
export class R2ContentProvider {
  private readonly bucket: R2BucketLike;
  private readonly prefix: string;
  constructor(bucket: R2BucketLike, prefix = "blobs/") {
    this.bucket = bucket;
    this.prefix = prefix;
  }
  async fetch(digest: string): Promise<Uint8Array | null> {
    const obj = await this.bucket.get(this.prefix + digest);
    return obj ? new Uint8Array(await obj.arrayBuffer()) : null;
  }
  async put(digest: string, content: Uint8Array | string): Promise<void> {
    await this.bucket.put(this.prefix + digest, content);
  }
}

/** 两步取用:fetch(digest) → verify(hash) → 返回内容;materialize 落位归部署层/调用侧。 */
export async function fetchVerified(provider: R2ContentProvider, digest: string): Promise<Uint8Array> {
  const content = await provider.fetch(digest);
  if (!content) throw new Error(`内容缺失:${digest}`);
  if (!verifyContent(digest, content)) throw new Error(`内容校验失败:${digest}`);
  return content;
}

/** 数据面建表(DO SQLite 数据面 schema 镜像 @cospi/core schema.ts/db.ts migrate——表真相源;core 纯面导出后改走 migrate(db))。 */
export function initDataPlane(db: SqliteDriver): void {
  db.exec(`
  CREATE TABLE IF NOT EXISTS trigger_msg (
    id TEXT PRIMARY KEY, ts TEXT NOT NULL, source TEXT NOT NULL,
    channel TEXT, sender TEXT, text TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ticket (
    id TEXT PRIMARY KEY, created_ts TEXT NOT NULL, updated_ts TEXT NOT NULL,
    stage TEXT NOT NULL, title TEXT NOT NULL, brief TEXT NOT NULL,
    user TEXT NOT NULL, channel TEXT NOT NULL, origin_trigger TEXT,
    model_alias TEXT NOT NULL DEFAULT 'worker', env_tier TEXT NOT NULL DEFAULT 'l0',
    repo TEXT, report TEXT, report_ts TEXT,
    exec_hint TEXT, caps TEXT, exec_attempts INTEGER NOT NULL DEFAULT 0,
    kind TEXT, budget_calls INTEGER, budget_tokens INTEGER, report_json TEXT, human TEXT,
    person TEXT, visibility TEXT NOT NULL DEFAULT 'owner', origin TEXT,
    destructive TEXT NOT NULL DEFAULT 'readonly', review_of TEXT, dryrun TEXT,
    asset_sha TEXT, asset_dirty INTEGER NOT NULL DEFAULT 0, plan_hash TEXT,
    hop_count INTEGER NOT NULL DEFAULT 0, origin_node TEXT
  );
  CREATE TABLE IF NOT EXISTS domain_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL,
    type TEXT NOT NULL, subject TEXT, data TEXT
  );
  CREATE TABLE IF NOT EXISTS usage_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT, gw_request_id TEXT NOT NULL, ts TEXT NOT NULL,
    user TEXT, channel TEXT, purpose TEXT, ticket TEXT, assignment TEXT,
    provider TEXT, model_id TEXT, model_class TEXT,
    tokens_in INTEGER, tokens_out INTEGER, cache_read INTEGER, reasoning INTEGER,
    transport TEXT, status TEXT, latency_ms INTEGER, http_status INTEGER,
    cost REAL NOT NULL DEFAULT 0,
    basis TEXT NOT NULL DEFAULT 'settled'
  );
  `);
}
