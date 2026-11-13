// Multi-device sync of a profile's bots, conversations, messages and long-term
// memory to the person's own rows in Supabase Postgres
// (supabase/migrations/0001_aster_sync.sql).
//
// Local-first: the harness keeps reading and writing messages.db, bots.json
// and workspaces/ exactly as before. Each local write also lands in a durable
// outbox (this profile's messages.db); a background pass upserts the outbox
// to PostgREST with the person's own access token, and pulls rows other
// devices wrote (`version > cursor`, a server-assigned sequence).
//
// What never syncs: credentials.bin, API keys, MCP OAuth tokens, engine homes
// (DATA_DIR/engine-homes), engine session cursors, local folder paths and
// permission grants. Bots and conversations travel as an allow-list of
// portable fields; text is secret-redacted before it leaves this Mac.
//
// The access token arrives from the desktop over the private utility-process
// port only (index.ts), never through argv or the environment, so no engine
// CLI or shell this server spawns can see it.
import type { DatabaseSync } from "node:sqlite";

import { APPROVAL_MODES } from "../../shared/approval-mode.ts";
import { redactSecretsInText } from "../../shared/redact.ts";

export const SYNC_TABLES = ["aster_bots", "aster_threads", "aster_memories", "aster_messages"] as const;
export type SyncTable = (typeof SYNC_TABLES)[number];

/** PostgREST on_conflict target per table: the primary key, user first. */
const CONFLICT: Record<SyncTable, string> = {
  aster_bots: "user_id,id",
  aster_threads: "user_id,id",
  aster_memories: "user_id,bot_id,path",
  aster_messages: "user_id,thread_id,id",
};

const PUSH_ROWS = 200;
const PUSH_BYTES = 900_000;
const PULL_PAGE = 500;
/** Re-read a little behind the cursor: a transaction that took a lower
 * version can commit after a higher one was already pulled. Applying is
 * idempotent, so the overlap only costs a few rows. */
const PULL_OVERLAP = 50;
const MAX_ATTEMPTS = 8;
const SAFE_APPROVAL = new Set<string>(APPROVAL_MODES.filter((mode) => mode !== "full" && mode !== "custom"));
const BOT_ID = /^[\w-]{1,128}$/;
const MEMORY_PATH = /^(?:MEMORY\.md|memory\/(?:[\w.-]+\/)*[\w.-]+\.md)$/;

// ── local schema ────────────────────────────────────────────────────────────

const SCHEMA_VERSION = 1;

/** Outbox, cursors and staged remote records, in the profile's messages.db.
 * Also sets the busy timeout every writer of this file needs. */
export function ensureSyncSchema(db: DatabaseSync): void {
  db.exec("PRAGMA busy_timeout = 5000");
  const version = Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version) || 0;
  if (version >= SCHEMA_VERSION) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS sync_outbox (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      table_name TEXT NOT NULL,
      row_key TEXT NOT NULL,
      user_id TEXT NOT NULL,
      payload TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      UNIQUE (table_name, row_key, user_id)
    );
    CREATE TABLE IF NOT EXISTS sync_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sync_inbox (
      table_name TEXT NOT NULL,
      row_key TEXT NOT NULL,
      user_id TEXT NOT NULL,
      payload TEXT NOT NULL,
      PRIMARY KEY (table_name, row_key, user_id)
    );
  `);
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
}

// ── portable rows (allow-lists) ─────────────────────────────────────────────

type Json = Record<string, unknown>;

function pick(source: Json, keys: readonly string[]): Json {
  const out: Json = {};
  for (const key of keys) if (source[key] !== undefined) out[key] = source[key];
  return out;
}

function redact(value: string | undefined | null): string | null {
  return typeof value === "string" ? redactSecretsInText(value) : null;
}

/** Never: cwd and avatar paths, computer/cloud backends, command
 * allow-lists, approval grants, engine session cursors, hook tokens. */
const BOT_FIELDS = [
  "id", "threadId", "name", "title", "description", "soul", "notifications", "color", "mascotExpression",
  "mascotBody", "modelSelection", "speakReplies", "voice", "voiceNotes", "pinned", "hidden", "section",
] as const;
const TASK_FIELDS = [
  "id", "threadId", "title", "createdAt", "titleFromFirstMessage", "archivedAt", "pinned", "asterMode",
  "growthStage", "updatedAt", "modelSelection",
] as const;

function safeApproval(mode: unknown): string | null {
  return typeof mode === "string" && SAFE_APPROVAL.has(mode) ? mode : null;
}

export function botRow(bot: Json): Json | null {
  if (typeof bot.id !== "string" || !BOT_ID.test(bot.id) || typeof bot.name !== "string") return null;
  const record = pick(bot, BOT_FIELDS);
  if (typeof record.soul === "string") record.soul = redactSecretsInText(record.soul);
  const approval = safeApproval(bot.approvalMode);
  if (approval) record.approvalMode = approval;
  return {
    id: bot.id,
    name: bot.name,
    soul: redact(bot.soul as string),
    model_selection: bot.modelSelection ?? null,
    approval_mode: approval,
    record,
    deleted_at: null,
  };
}

export function threadRows(bot: Json): Json[] {
  if (typeof bot.id !== "string" || !BOT_ID.test(bot.id) || !Array.isArray(bot.tasks)) return [];
  return (bot.tasks as Json[]).flatMap((task) => {
    if (typeof task.id !== "string" || !BOT_ID.test(task.id)) return [];
    const record = pick(task, TASK_FIELDS);
    return [{
      id: task.id,
      bot_id: bot.id,
      title: typeof task.title === "string" ? task.title : null,
      archived_at: typeof task.archivedAt === "number" ? new Date(task.archivedAt).toISOString() : null,
      aster_mode: typeof task.asterMode === "string" ? task.asterMode : null,
      growth_stage: typeof task.growthStage === "string" ? task.growthStage : null,
      record,
      deleted_at: null,
    }];
  });
}

export function messageRow(threadId: string, message: Json): Json | null {
  if (typeof message.id !== "string" || typeof message.role !== "string" || typeof message.kind !== "string") return null;
  let body: Json;
  try {
    body = JSON.parse(redactSecretsInText(JSON.stringify(message))) as Json;
  } catch {
    body = { ...message, text: redact(message.text as string) };
  }
  return {
    thread_id: threadId,
    id: message.id,
    at: Number(message.at) || 0,
    role: message.role,
    kind: message.kind,
    text: redact(message.text as string),
    body_json: body,
    send_id: typeof message.sendId === "string" ? message.sendId : null,
  };
}

export function memoryRow(botId: string, path: string, text: string | null): Json | null {
  if (!BOT_ID.test(botId) || !MEMORY_PATH.test(path) || path.includes("..")) return null;
  return text === null
    ? { bot_id: botId, path, text: "", deleted_at: new Date().toISOString() }
    : { bot_id: botId, path, text: redactSecretsInText(text), deleted_at: null };
}

function rowKey(table: SyncTable, row: Json): string {
  switch (table) {
    case "aster_messages": return `${row.thread_id}\u0000${row.id}`;
    case "aster_memories": return `${row.bot_id}\u0000${row.path}`;
    default: return String(row.id);
  }
}

// ── restoring staged bots and conversations at boot ─────────────────────────

/** A bot pulled from another device, made loadable here: portable settings
 * only, fresh local state (no engine sessions, no folder, no grants). */
export function restoredBot(record: Json, threads: Json[]): Json {
  const bot: Json = {
    ...pick(record, BOT_FIELDS),
    title: typeof record.title === "string" ? record.title : "",
    description: typeof record.description === "string" ? record.description : "",
    notifications: record.notifications !== false,
    avatarUrl: null,
    unread: false,
    busy: false,
    activity: "idle",
    resumeCursors: {},
    tasks: threads.map((thread) => ({ ...pick(thread, TASK_FIELDS), resumeCursors: {} })),
  };
  const approval = safeApproval(record.approvalMode);
  if (approval) bot.approvalMode = approval;
  return bot;
}

/** Merge bots and conversations other devices created into bots.json,
 * before the Store loads it. Local records always win: a staged record only
 * adds what this Mac does not have. Returns how many were added. */
export function mergeStagedRecords(input: {
  db: DatabaseSync;
  readBots: () => Json[];
  writeBots: (bots: Json[]) => void;
}): { bots: number; threads: number } {
  const staged = input.db.prepare("SELECT table_name, row_key, user_id, payload FROM sync_inbox").all() as Array<{ table_name: string; row_key: string; user_id: string; payload: string }>;
  if (!staged.length) return { bots: 0, threads: 0 };
  const bots = input.readBots();
  const byId = new Map(bots.map((bot) => [String(bot.id), bot]));
  const done: Array<{ table_name: string; row_key: string; user_id: string }> = [];
  const parse = (payload: string): Json | null => { try { return JSON.parse(payload) as Json; } catch { return null; } };
  let addedBots = 0;
  let addedThreads = 0;
  const threadsOf = new Map<string, Json[]>();
  for (const row of staged.filter((entry) => entry.table_name === "aster_threads")) {
    const remote = parse(row.payload);
    if (!remote || typeof remote.bot_id !== "string" || remote.deleted_at) {
      done.push(row);
      continue;
    }
    threadsOf.set(remote.bot_id, [...(threadsOf.get(remote.bot_id) ?? []), { ...(remote.record as Json), __row: row }]);
  }
  for (const row of staged.filter((entry) => entry.table_name === "aster_bots")) {
    const remote = parse(row.payload);
    done.push(row);
    if (!remote || remote.deleted_at || typeof remote.id !== "string" || byId.has(remote.id)) continue;
    const record = { ...(remote.record as Json), id: remote.id, name: remote.name, soul: remote.soul ?? "", modelSelection: remote.model_selection ?? (remote.record as Json)?.modelSelection };
    if (!record.modelSelection) continue;
    const bot = restoredBot(record, []);
    bots.push(bot);
    byId.set(remote.id, bot);
    addedBots++;
  }
  for (const [botId, threads] of threadsOf) {
    const bot = byId.get(botId);
    if (!bot) continue; // its bot has not arrived yet: keep it staged
    const tasks = Array.isArray(bot.tasks) ? (bot.tasks as Json[]) : (bot.tasks = []) as Json[];
    for (const thread of threads) {
      const row = thread.__row as { table_name: string; row_key: string; user_id: string };
      delete thread.__row;
      done.push(row);
      if (typeof thread.id !== "string" || tasks.some((task) => task.id === thread.id)) continue;
      tasks.push({ ...pick(thread, TASK_FIELDS), resumeCursors: {} });
      addedThreads++;
    }
  }
  if (addedBots || addedThreads) input.writeBots(bots);
  const remove = input.db.prepare("DELETE FROM sync_inbox WHERE table_name = ? AND row_key = ? AND user_id = ?");
  for (const row of done) remove.run(row.table_name, row.row_key, row.user_id);
  return { bots: addedBots, threads: addedThreads };
}

// ── the sync engine ─────────────────────────────────────────────────────────

export interface SyncSession {
  url: string;
  anonKey: string;
  accessToken: string;
  userId: string;
  expiresAt: number;
}

export interface SyncAppliers {
  /** Insert a pulled message if this Mac does not have it. */
  message(threadId: string, message: Json): void;
  /** Write (or remove) a pulled memory file. */
  memory(botId: string, path: string, text: string | null, updatedAt: number): void;
}

export interface SyncStatus {
  configured: boolean;
  userId: string | null;
  pending: number;
  lastPushAt: number | null;
  lastPullAt: number | null;
  lastError: string | null;
}

export class SupabaseSync {
  private readonly db: DatabaseSync;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly apply: SyncAppliers;
  private readonly log: (message: string) => void;
  private session: SyncSession | null = null;
  private applyingRemote = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running: Promise<void> | null = null;
  private lastPushAt: number | null = null;
  private lastPullAt: number | null = null;
  private lastError: string | null = null;
  private readonly sent = new Map<string, string>();
  private knownBots: Set<string> | null = null;
  private knownThreads: Map<string, string> | null = null;
  /** Asks the desktop for a fresh token when the server refuses this one. */
  onTokenRejected: (() => void) | null = null;

  constructor(options: { db: DatabaseSync; apply: SyncAppliers; fetchImpl?: typeof fetch; now?: () => number; log?: (message: string) => void }) {
    this.db = options.db;
    ensureSyncSchema(this.db);
    this.apply = options.apply;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.now = options.now ?? Date.now;
    this.log = options.log ?? ((message) => console.log(`[sync] ${message}`));
  }

  private state(key: string): string | null {
    return (this.db.prepare("SELECT value FROM sync_state WHERE key = ?").get(key) as { value: string } | undefined)?.value ?? null;
  }

  private setState(key: string, value: string): void {
    this.db.prepare("INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  /** The person this profile syncs as. Kept after a token expires, so edits
   * made offline or while signed out of the session still queue for them. */
  get userId(): string | null {
    return this.session?.userId ?? this.state("user_id");
  }

  /** From the desktop's private port. null stops sync (signed out). */
  setSession(session: SyncSession | null): { firstLink: boolean } {
    if (!session) {
      this.session = null;
      return { firstLink: false };
    }
    const previous = this.state("user_id");
    this.session = session;
    this.setState("user_id", session.userId);
    // A different account: this Mac's data has not been sent to it yet.
    const firstLink = previous !== session.userId || this.state(`backfilled:${session.userId}`) !== "1";
    return { firstLink };
  }

  markBackfilled(): void {
    if (this.userId) this.setState(`backfilled:${this.userId}`, "1");
  }

  /** Queue a row (coalesced per key: only the newest version is sent). */
  enqueue(table: SyncTable, row: Json | null): void {
    const userId = this.userId;
    if (!row || !userId || this.applyingRemote > 0) return;
    const payload = JSON.stringify(row);
    const key = rowKey(table, row);
    const cacheKey = `${table}\u0000${key}`;
    // Store saves rewrite every bot; only changed bots and conversations are
    // queued again. (Messages and memory files are queued per write.)
    if (table === "aster_bots" || table === "aster_threads") {
      if (this.sent.get(cacheKey) === payload) return;
      this.sent.set(cacheKey, payload);
    }
    this.db.prepare(`
      INSERT INTO sync_outbox (table_name, row_key, user_id, payload) VALUES (?, ?, ?, ?)
      ON CONFLICT (table_name, row_key, user_id) DO UPDATE SET payload = excluded.payload, attempts = 0
    `).run(table, key, userId, payload);
  }

  enqueueBots(bots: Json[]): void {
    const botIds = new Set<string>();
    const threadBots = new Map<string, string>();
    for (const bot of bots) {
      const row = botRow(bot);
      if (row) botIds.add(String(row.id));
      this.enqueue("aster_bots", row);
      for (const thread of threadRows(bot)) {
        threadBots.set(String(thread.id), String(thread.bot_id));
        this.enqueue("aster_threads", thread);
      }
    }
    // A bot or conversation removed here is removed on other devices too
    // (a tombstone; nothing is hard-deleted in Supabase).
    if (this.knownBots) {
      const at = new Date(this.now()).toISOString();
      for (const id of this.knownBots) {
        if (!botIds.has(id)) this.enqueue("aster_bots", { id, name: "", soul: null, model_selection: null, approval_mode: null, record: {}, deleted_at: at });
      }
      for (const [id, botId] of this.knownThreads ?? []) {
        if (!threadBots.has(id)) this.enqueue("aster_threads", { id, bot_id: botId, title: null, archived_at: null, aster_mode: null, growth_stage: null, record: {}, deleted_at: at });
      }
    }
    this.knownBots = botIds;
    this.knownThreads = threadBots;
  }

  enqueueMessage(threadId: string, message: Json): void {
    this.enqueue("aster_messages", messageRow(threadId, message));
  }

  enqueueMemory(botId: string, path: string, text: string | null): void {
    this.enqueue("aster_memories", memoryRow(botId, path, text));
  }

  /** Every message already in this profile, once per account. */
  enqueueAllMessages(): number {
    const rows = this.db.prepare("SELECT thread_id, json FROM messages").all() as Array<{ thread_id: string; json: string }>;
    for (const row of rows) {
      try {
        this.enqueueMessage(row.thread_id, JSON.parse(row.json) as Json);
      } catch {
        // an unreadable row stays local
      }
    }
    return rows.length;
  }

  pending(): number {
    const userId = this.userId;
    if (!userId) return 0;
    return Number((this.db.prepare("SELECT count(*) AS n FROM sync_outbox WHERE user_id = ?").get(userId) as { n: number }).n);
  }

  status(): SyncStatus {
    return {
      configured: this.session !== null,
      userId: this.userId,
      pending: this.pending(),
      lastPushAt: this.lastPushAt,
      lastPullAt: this.lastPullAt,
      lastError: this.lastError,
    };
  }

  private usable(): SyncSession | null {
    const session = this.session;
    if (!session || session.expiresAt <= this.now() + 5_000) return null;
    return session;
  }

  private headers(session: SyncSession, extra: Record<string, string> = {}): Record<string, string> {
    return { apikey: session.anonKey, authorization: `Bearer ${session.accessToken}`, ...extra };
  }

  private rejected(status: number): boolean {
    if (status !== 401 && status !== 403) return false;
    this.lastError = "Supabase refused this sign-in; waiting for a fresh one";
    this.session = null;
    this.onTokenRejected?.();
    return true;
  }

  private async post(session: SyncSession, table: SyncTable, rows: Json[]): Promise<number> {
    const target = new URL(`/rest/v1/${table}`, session.url);
    target.searchParams.set("on_conflict", CONFLICT[table]);
    const response = await this.fetchImpl(target, {
      method: "POST",
      headers: this.headers(session, { "content-type": "application/json", prefer: "resolution=merge-duplicates,return=minimal" }),
      body: JSON.stringify(rows),
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    await response.arrayBuffer().catch(() => undefined);
    return response.status;
  }

  /** Send queued rows, oldest first, in size-bounded batches per table. */
  async push(): Promise<number> {
    const session = this.usable();
    if (!session) return 0;
    let sent = 0;
    for (;;) {
      const batch = this.db.prepare(
        "SELECT seq, table_name, payload, attempts FROM sync_outbox WHERE user_id = ? ORDER BY seq LIMIT ?",
      ).all(session.userId, PUSH_ROWS) as Array<{ seq: number; table_name: SyncTable; payload: string; attempts: number }>;
      if (!batch.length) break;
      const table = batch[0]!.table_name;
      const group: typeof batch = [];
      let bytes = 0;
      for (const entry of batch) {
        if (entry.table_name !== table || (group.length && bytes + entry.payload.length > PUSH_BYTES)) break;
        group.push(entry);
        bytes += entry.payload.length;
      }
      const rows = group.map((entry) => ({ ...(JSON.parse(entry.payload) as Json), user_id: session.userId }));
      let status: number;
      try {
        status = await this.post(session, table, rows);
      } catch (error) {
        this.lastError = `Supabase unreachable: ${(error as Error).message}`;
        return sent;
      }
      if (this.rejected(status)) return sent;
      const settle = this.db.prepare("DELETE FROM sync_outbox WHERE seq = ? AND payload = ?");
      if (status >= 200 && status < 300) {
        for (const entry of group) settle.run(entry.seq, entry.payload);
        sent += group.length;
        this.lastPushAt = this.now();
        this.lastError = null;
        continue;
      }
      if (status === 429 || status >= 500) {
        this.lastError = `Supabase is busy (HTTP ${status})`;
        return sent;
      }
      // A rejected batch: try its rows one by one so one bad row cannot hold
      // the rest back forever; a row that keeps failing is dropped.
      for (const entry of group) {
        const one = await this.post(session, table, [{ ...(JSON.parse(entry.payload) as Json), user_id: session.userId }]).catch(() => 0);
        if (this.rejected(one)) return sent;
        if (one >= 200 && one < 300) {
          settle.run(entry.seq, entry.payload);
          sent++;
        } else if (entry.attempts + 1 >= MAX_ATTEMPTS) {
          settle.run(entry.seq, entry.payload);
          this.log(`dropped a ${table} row Supabase kept refusing (HTTP ${one})`);
        } else {
          this.db.prepare("UPDATE sync_outbox SET attempts = attempts + 1 WHERE seq = ?").run(entry.seq);
        }
      }
      this.lastError = `Supabase refused some ${table} rows (HTTP ${status})`;
      return sent;
    }
    return sent;
  }

  private withoutEcho<T>(work: () => T): T {
    this.applyingRemote++;
    try {
      return work();
    } finally {
      this.applyingRemote--;
    }
  }

  private applyRow(table: SyncTable, row: Json): void {
    if (table === "aster_messages") {
      if (typeof row.thread_id === "string" && row.body_json && typeof row.body_json === "object") {
        this.withoutEcho(() => this.apply.message(row.thread_id as string, row.body_json as Json));
      }
      return;
    }
    if (table === "aster_memories") {
      const botId = String(row.bot_id ?? "");
      const path = String(row.path ?? "");
      if (!BOT_ID.test(botId) || !MEMORY_PATH.test(path) || path.includes("..")) return;
      const updatedAt = Date.parse(String(row.updated_at ?? "")) || 0;
      this.withoutEcho(() => this.apply.memory(botId, path, row.deleted_at ? null : String(row.text ?? ""), updatedAt));
      return;
    }
    // Bots and conversations are merged into bots.json at the next start
    // (mergeStagedRecords): the running Store owns that file.
    this.db.prepare(`
      INSERT INTO sync_inbox (table_name, row_key, user_id, payload) VALUES (?, ?, ?, ?)
      ON CONFLICT (table_name, row_key, user_id) DO UPDATE SET payload = excluded.payload
    `).run(table, rowKey(table, row), String(row.user_id), JSON.stringify(row));
  }

  /** Pull what other devices wrote since this Mac last looked. */
  async pull(): Promise<number> {
    const session = this.usable();
    if (!session) return 0;
    let applied = 0;
    for (const table of SYNC_TABLES) {
      const cursorKey = `cursor:${session.userId}:${table}`;
      let cursor = Number(this.state(cursorKey) ?? 0);
      let from = Math.max(0, cursor - PULL_OVERLAP);
      for (;;) {
        const target = new URL(`/rest/v1/${table}`, session.url);
        target.searchParams.set("select", "*");
        target.searchParams.set("version", `gt.${from}`);
        target.searchParams.set("order", "version.asc");
        target.searchParams.set("limit", String(PULL_PAGE));
        let response: Response;
        try {
          response = await this.fetchImpl(target, { headers: this.headers(session), redirect: "error", signal: AbortSignal.timeout(30_000) });
        } catch (error) {
          this.lastError = `Supabase unreachable: ${(error as Error).message}`;
          return applied;
        }
        if (this.rejected(response.status)) return applied;
        if (!response.ok) {
          this.lastError = `Supabase pull failed (HTTP ${response.status})`;
          return applied;
        }
        const rows = await response.json() as Json[];
        for (const row of rows) {
          // RLS already scopes rows to this user; never apply anyone else's.
          if (row.user_id !== session.userId) continue;
          this.applyRow(table, row);
          applied++;
          cursor = Math.max(cursor, Number(row.version) || 0);
        }
        this.setState(cursorKey, String(cursor));
        if (rows.length < PULL_PAGE) break;
        from = Number(rows.at(-1)?.version) || cursor;
      }
    }
    this.lastPullAt = this.now();
    return applied;
  }

  /** One push-then-pull pass; concurrent callers share it. */
  sync(): Promise<void> {
    this.running ??= (async () => {
      try {
        await this.push();
        await this.pull();
      } catch (error) {
        this.lastError = (error as Error).message;
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  start(intervalMs = 60_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.sync(), intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
