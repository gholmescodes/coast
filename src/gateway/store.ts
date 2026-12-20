import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";
import { CoastError } from "../core/errors.js";
import { PLANS, type PlanId } from "./plans.js";

export const SCOPES = ["chat", "route", "models", "usage"] as const;
export type Scope = (typeof SCOPES)[number];

export type User = {
  id: string;
  email: string;
  name: string | null;
  plan: PlanId;
  status: "active" | "suspended";
  createdAt: number;
};

export type ApiKey = {
  id: string;
  userId: string;
  name: string;
  /** Safe to show: `coast_sk_<id>_…<last4>`. */
  display: string;
  scopes: Scope[];
  createdAt: number;
  lastUsedAt: number | null;
  expiresAt: number | null;
  revokedAt: number | null;
};

/** One API call. Never holds prompt or answer text. */
export type UsageRecord = {
  requestId: string;
  userId: string;
  keyId: string | null;
  endpoint: string;
  requestedModel: string | null;
  servedModel: string | null;
  policy: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number | null;
  latencyMs: number;
  ttftMs: number | null;
  status: number;
  errorClass: string | null;
  endUser: string | null;
  createdAt: number;
};

export type UsageRow = {
  bucket: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  errors: number;
};

const KEY_PREFIX = "coast_sk_";
const KEY_PATTERN = /^coast_sk_([a-z0-9]{12})_([A-Za-z0-9]{40})$/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/;

/** Where the gateway keeps its database unless config or $COAST_DB says otherwise. */
export function defaultDbPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.COAST_DB) return env.COAST_DB;
  const base = env.XDG_DATA_HOME || join(homedir(), ".local", "share");
  return join(base, "coast", "coast.db");
}

function id(prefix: string, bytes = 9): string {
  return `${prefix}_${randomBytes(bytes).toString("base64url").replace(/[-_]/g, "x")}`;
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
function base62(length: number): string {
  // Rejection sampling keeps every character equally likely.
  let out = "";
  while (out.length < length) {
    for (const byte of randomBytes(length * 2)) {
      if (byte < 248 && out.length < length) out += BASE62[byte % 62];
    }
  }
  return out;
}

function lowerAlnum(length: number): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  while (out.length < length) {
    for (const byte of randomBytes(length * 2)) {
      if (byte < 252 && out.length < length) out += chars[byte % 36];
    }
  }
  return out;
}

const MIGRATIONS = [
  `CREATE TABLE users (
     id TEXT PRIMARY KEY,
     email TEXT NOT NULL UNIQUE,
     name TEXT,
     plan TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'active',
     created_at INTEGER NOT NULL
   );
   CREATE TABLE api_keys (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id),
     name TEXT NOT NULL,
     hash BLOB NOT NULL,
     last4 TEXT NOT NULL,
     scopes TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     last_used_at INTEGER,
     expires_at INTEGER,
     revoked_at INTEGER
   );
   CREATE INDEX api_keys_user ON api_keys(user_id);
   CREATE TABLE usage (
     request_id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL,
     key_id TEXT,
     endpoint TEXT NOT NULL,
     requested_model TEXT,
     served_model TEXT,
     policy TEXT,
     input_tokens INTEGER NOT NULL,
     output_tokens INTEGER NOT NULL,
     cache_read_tokens INTEGER NOT NULL,
     cost_usd REAL,
     latency_ms REAL NOT NULL,
     ttft_ms REAL,
     status INTEGER NOT NULL,
     error_class TEXT,
     end_user TEXT,
     created_at INTEGER NOT NULL
   );
   CREATE INDEX usage_user_time ON usage(user_id, created_at);`,
];

type Row = Record<string, unknown>;

async function loadSqlite(): Promise<typeof import("node:sqlite")> {
  // node:sqlite is stable enough for this and needs no native build; silence only its notice.
  const original = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    const text = typeof warning === "string" ? warning : warning.message;
    if (/SQLite is an experimental feature/.test(text)) return;
    return (original as (...args: unknown[]) => void).call(process, warning, ...rest);
  }) as typeof process.emitWarning;
  try {
    return await import("node:sqlite");
  } finally {
    process.emitWarning = original;
  }
}

/**
 * Users, API keys and usage, in SQLite. Synchronous queries on an indexed local
 * file: microseconds per call, so it sits on the request path without a pool.
 */
export class Store {
  private constructor(private readonly db: DatabaseSyncType) {}

  static async open(path: string = defaultDbPath()): Promise<Store> {
    const { DatabaseSync } = await loadSqlite();
    if (path !== ":memory:") {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    }
    const db = new DatabaseSync(path);
    if (path !== ":memory:") chmodSync(path, 0o600);
    db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 2000;");
    const store = new Store(db);
    store.migrate();
    return store;
  }

  close(): void {
    this.db.close();
  }

  ping(): boolean {
    return (this.db.prepare("SELECT 1 AS ok").get() as Row | undefined)?.ok === 1;
  }

  private migrate(): void {
    const version = (this.db.prepare("PRAGMA user_version").get() as Row).user_version as number;
    for (let v = version; v < MIGRATIONS.length; v++) {
      this.db.exec("BEGIN");
      try {
        this.db.exec(MIGRATIONS[v] as string);
        this.db.exec(`PRAGMA user_version = ${v + 1}`);
        this.db.exec("COMMIT");
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
    }
  }

  // ---- users

  createUser(input: { email: string; name?: string; plan?: PlanId }, now = Date.now()): User {
    const email = input.email.trim().toLowerCase();
    if (!EMAIL.test(email))
      throw new CoastError("invalid_request", `"${input.email}" is not a valid email.`);
    const plan = input.plan ?? "free";
    if (!(plan in PLANS)) throw new CoastError("invalid_request", `Unknown plan "${plan}".`);
    if (this.findUser(email))
      throw new CoastError("invalid_request", `A user with email ${email} already exists.`);
    const user: User = {
      id: id("usr"),
      email,
      name: input.name ?? null,
      plan,
      status: "active",
      createdAt: now,
    };
    this.db
      .prepare(
        "INSERT INTO users (id, email, name, plan, status, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(user.id, user.email, user.name, user.plan, user.status, user.createdAt);
    return user;
  }

  /** By id (usr_…) or email. */
  findUser(idOrEmail: string): User | undefined {
    const row = this.db
      .prepare("SELECT * FROM users WHERE id = ? OR email = ?")
      .get(idOrEmail, idOrEmail.trim().toLowerCase()) as Row | undefined;
    return row ? toUser(row) : undefined;
  }

  requireUser(idOrEmail: string): User {
    const user = this.findUser(idOrEmail);
    if (!user) throw new CoastError("invalid_request", `No user "${idOrEmail}".`);
    return user;
  }

  listUsers(): User[] {
    return (this.db.prepare("SELECT * FROM users ORDER BY created_at").all() as Row[]).map(toUser);
  }

  setPlan(userId: string, plan: PlanId): void {
    if (!(plan in PLANS)) throw new CoastError("invalid_request", `Unknown plan "${plan}".`);
    this.db.prepare("UPDATE users SET plan = ? WHERE id = ?").run(plan, userId);
  }

  setStatus(userId: string, status: User["status"]): void {
    this.db.prepare("UPDATE users SET status = ? WHERE id = ?").run(status, userId);
  }

  // ---- keys

  /** Create a key. The secret is returned once and only its hash is stored. */
  createKey(
    userId: string,
    input: { name?: string; scopes?: Scope[]; expiresAt?: number | null } = {},
    now = Date.now(),
  ): { key: ApiKey; secret: string } {
    this.requireUser(userId);
    const scopes = input.scopes?.length ? [...new Set(input.scopes)] : [...SCOPES];
    for (const scope of scopes) {
      if (!(SCOPES as readonly string[]).includes(scope)) {
        throw new CoastError(
          "invalid_request",
          `Unknown scope "${scope}". Scopes: ${SCOPES.join(", ")}.`,
        );
      }
    }
    const keyId = lowerAlnum(12);
    const secret = `${KEY_PREFIX}${keyId}_${base62(40)}`;
    const last4 = secret.slice(-4);
    this.db
      .prepare(
        "INSERT INTO api_keys (id, user_id, name, hash, last4, scopes, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        keyId,
        userId,
        input.name ?? "default",
        sha256(secret),
        last4,
        scopes.join(","),
        now,
        input.expiresAt ?? null,
      );
    return { key: this.getKey(keyId) as ApiKey, secret };
  }

  getKey(keyId: string): ApiKey | undefined {
    const row = this.db.prepare("SELECT * FROM api_keys WHERE id = ?").get(keyId) as
      | Row
      | undefined;
    return row ? toKey(row) : undefined;
  }

  listKeys(userId?: string): ApiKey[] {
    const rows = userId
      ? this.db.prepare("SELECT * FROM api_keys WHERE user_id = ? ORDER BY created_at").all(userId)
      : this.db.prepare("SELECT * FROM api_keys ORDER BY created_at").all();
    return (rows as Row[]).map(toKey);
  }

  revokeKey(keyId: string, now = Date.now()): boolean {
    const result = this.db
      .prepare("UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
      .run(now, keyId);
    return Number(result.changes) > 0;
  }

  /**
   * Check a presented secret. Returns why it failed, so the API can answer precisely
   * without revealing whether a key id exists (unknown and wrong both say "invalid").
   */
  verifyKey(
    secret: string,
    now = Date.now(),
  ):
    | { ok: true; key: ApiKey; user: User }
    | { ok: false; reason: "invalid" | "revoked" | "expired" | "suspended" } {
    const match = KEY_PATTERN.exec(secret);
    const row = match
      ? (this.db.prepare("SELECT * FROM api_keys WHERE id = ?").get(match[1] as string) as
          | Row
          | undefined)
      : undefined;
    // Compare against a dummy hash when there is no row, so timing doesn't reveal key ids.
    const expected = row ? Buffer.from(row.hash as Uint8Array) : sha256("no-such-key");
    const matches = timingSafeEqual(sha256(secret), expected) && Boolean(row);
    if (!matches || !row) return { ok: false, reason: "invalid" };
    const key = toKey(row);
    if (key.revokedAt !== null) return { ok: false, reason: "revoked" };
    if (key.expiresAt !== null && key.expiresAt <= now) return { ok: false, reason: "expired" };
    const user = this.findUser(key.userId);
    if (user?.status !== "active") return { ok: false, reason: "suspended" };
    return { ok: true, key, user };
  }

  touchKey(keyId: string, now = Date.now()): void {
    this.db.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?").run(now, keyId);
  }

  // ---- usage

  recordUsage(r: UsageRecord): void {
    this.db
      .prepare(
        `INSERT INTO usage (request_id, user_id, key_id, endpoint, requested_model, served_model, policy,
           input_tokens, output_tokens, cache_read_tokens, cost_usd, latency_ms, ttft_ms, status,
           error_class, end_user, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        r.requestId,
        r.userId,
        r.keyId,
        r.endpoint,
        r.requestedModel,
        r.servedModel,
        r.policy,
        r.inputTokens,
        r.outputTokens,
        r.cacheReadTokens,
        r.costUsd,
        r.latencyMs,
        r.ttftMs,
        r.status,
        r.errorClass,
        r.endUser,
        r.createdAt,
      );
  }

  /** Input + output tokens a user has used since a time (for daily quotas). */
  tokensSince(userId: string, since: number): number {
    const row = this.db
      .prepare(
        "SELECT COALESCE(SUM(input_tokens + output_tokens), 0) AS total FROM usage WHERE user_id = ? AND created_at >= ?",
      )
      .get(userId, since) as Row;
    return Number(row.total);
  }

  usageSummary(options: {
    userId?: string;
    since: number;
    groupBy: "day" | "model" | "user";
  }): UsageRow[] {
    const bucket =
      options.groupBy === "day"
        ? "strftime('%Y-%m-%d', created_at / 1000, 'unixepoch')"
        : options.groupBy === "model"
          ? "COALESCE(served_model, requested_model, endpoint)"
          : "user_id";
    const where = options.userId ? "user_id = ? AND created_at >= ?" : "created_at >= ?";
    const params = options.userId ? [options.userId, options.since] : [options.since];
    const rows = this.db
      .prepare(
        `SELECT ${bucket} AS bucket, COUNT(*) AS requests,
           SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens,
           COALESCE(SUM(cost_usd), 0) AS cost_usd, SUM(status >= 400) AS errors
         FROM usage WHERE ${where} GROUP BY bucket ORDER BY bucket`,
      )
      .all(...params) as Row[];
    return rows.map((r) => ({
      bucket: String(r.bucket),
      requests: Number(r.requests),
      inputTokens: Number(r.input_tokens),
      outputTokens: Number(r.output_tokens),
      costUsd: Math.round(Number(r.cost_usd) * 1e6) / 1e6,
      errors: Number(r.errors),
    }));
  }
}

function toUser(row: Row): User {
  return {
    id: String(row.id),
    email: String(row.email),
    name: row.name === null ? null : String(row.name),
    plan: String(row.plan) as PlanId,
    status: String(row.status) as User["status"],
    createdAt: Number(row.created_at),
  };
}

function toKey(row: Row): ApiKey {
  const num = (value: unknown) => (value === null || value === undefined ? null : Number(value));
  return {
    id: String(row.id),
    userId: String(row.user_id),
    name: String(row.name),
    display: `${KEY_PREFIX}${String(row.id)}_…${String(row.last4)}`,
    scopes: String(row.scopes).split(",") as Scope[],
    createdAt: Number(row.created_at),
    lastUsedAt: num(row.last_used_at),
    expiresAt: num(row.expires_at),
    revokedAt: num(row.revoked_at),
  };
}
