import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";

import { stripWorkspaceCredentialEnv } from "../config.ts";
import { parseSessionMessage } from "./profile-sync.ts";
import { botRow, memoryRow, mergeStagedRecords, messageRow, SupabaseSync, type SyncSession } from "./supabase-sync.ts";

const SAM = "11111111-1111-4111-8111-111111111111";
const KAI = "22222222-2222-4222-8222-222222222222";
const KEYS: Record<string, string> = {
  aster_bots: "user_id,id", aster_threads: "user_id,id", aster_memories: "user_id,bot_id,path", aster_messages: "user_id,thread_id,id",
};

/** PostgREST + RLS stand-in: the bearer token names the user; rows of other
 * users are invisible and cannot be written; version is server-assigned. */
function fakePostgrest() {
  let version = 0;
  const tables = new Map<string, Map<string, Record<string, unknown>>>();
  const requests: Array<{ method: string; table: string; auth: string }> = [];
  let refuse = false;
  const fetchImpl = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const table = url.pathname.replace("/rest/v1/", "");
    const auth = String(new Headers(init?.headers).get("authorization"));
    requests.push({ method: init?.method ?? "GET", table, auth });
    if (refuse) return new Response("{}", { status: 401 });
    const user = auth.replace("Bearer token-", "");
    const rows = tables.get(table) ?? new Map();
    tables.set(table, rows);
    if (init?.method === "POST") {
      expect(new Headers(init.headers).get("prefer")).toContain("resolution=merge-duplicates");
      expect(url.searchParams.get("on_conflict")).toBe(KEYS[table]);
      for (const row of JSON.parse(String(init.body)) as Array<Record<string, unknown>>) {
        if (row.user_id !== user) return new Response("{}", { status: 403 }); // WITH CHECK
        const key = KEYS[table]!.split(",").map((column) => String(row[column])).join("|");
        rows.set(key, { ...rows.get(key), ...row, version: ++version, updated_at: new Date().toISOString() });
      }
      return new Response(null, { status: 201 });
    }
    const after = Number(url.searchParams.get("version")!.replace("gt.", ""));
    const visible = [...rows.values()].filter((row) => row.user_id === user && Number(row.version) > after)
      .sort((a, b) => Number(a.version) - Number(b.version)).slice(0, Number(url.searchParams.get("limit")));
    return Response.json(visible);
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, tables, requests, refuse: (value: boolean) => { refuse = value; } };
}

function device(server: ReturnType<typeof fakePostgrest>) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE messages (thread_id TEXT, id TEXT, json TEXT, PRIMARY KEY (thread_id, id))");
  const applied = { messages: [] as Array<{ threadId: string; id: unknown }>, memories: [] as Array<{ botId: string; path: string; text: string | null }> };
  const sync = new SupabaseSync({
    db,
    fetchImpl: server.fetchImpl,
    log: () => {},
    apply: {
      message: (threadId, message) => {
        applied.messages.push({ threadId, id: message.id });
        // a real applier writes through message-db, which queues the write:
        sync.enqueueMessage(threadId, message);
      },
      memory: (botId, path, text) => applied.memories.push({ botId, path, text }),
    },
  });
  return { db, sync, applied };
}

const session = (userId: string, expiresAt = Date.now() + 3_600_000): SyncSession =>
  ({ url: "https://abc.supabase.co", anonKey: "sb_publishable_x", accessToken: `token-${userId}`, userId, expiresAt });

const bot = {
  id: "koda", name: "Koda", soul: "Helpful. api key sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  modelSelection: { instanceId: "claude", model: "sonnet" }, approvalMode: "full", cwd: "/Users/me/secret-project",
  alwaysAllow: ["rm -rf"], approvalGrant: { token: "x" }, resumeCursors: { claude: "session-1" }, avatarUrl: "/Users/me/a.png",
  tasks: [{ id: "t1", threadId: "th1", title: "Plan", createdAt: 1, asterMode: "creative", resumeCursors: { claude: "s" }, alwaysAllow: ["x"] }],
};

describe("portable rows never carry secrets, paths, grants or engine sessions", () => {
  it("allow-lists bot and conversation fields", () => {
    const row = botRow(bot)!;
    const text = JSON.stringify(row);
    for (const leak of ["/Users/me", "rm -rf", "approvalGrant", "resumeCursors", "session-1", "sk-ant-api03"]) expect(text).not.toContain(leak);
    expect(row.approval_mode).toBeNull(); // Full access needs a grant on this Mac
    expect(row.model_selection).toEqual(bot.modelSelection);
    expect(messageRow("th1", { id: "m1", role: "user", kind: "text", at: 5, text: "my key is sk-ant-api03-BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB" })!.text).not.toContain("sk-ant-api03-BBBB");
    expect(memoryRow("koda", "../../etc/passwd.md", "x")).toBeNull();
    expect(memoryRow("koda", "memory/notes.md", "hi")).toMatchObject({ bot_id: "koda", path: "memory/notes.md", text: "hi" });
  });
});

describe("outbox push and cursor pull", () => {
  it("pushes idempotently, coalesces, and another device pulls each row once", async () => {
    const server = fakePostgrest();
    const mac = device(server);
    mac.sync.setSession(session(SAM));
    mac.sync.enqueueBots([bot]);
    mac.sync.enqueueBots([bot]); // a Store save that changed nothing
    mac.sync.enqueueMessage("th1", { id: "m1", role: "user", kind: "text", at: 1, text: "hi" });
    mac.sync.enqueueMessage("th1", { id: "m1", role: "user", kind: "text", at: 1, text: "hi there" }); // coalesced
    mac.sync.enqueueMemory("koda", "MEMORY.md", "likes tea");
    expect(mac.sync.pending()).toBe(4);
    expect(await mac.sync.push()).toBe(4);
    expect(mac.sync.pending()).toBe(0);
    expect(await mac.sync.push()).toBe(0);
    expect(server.tables.get("aster_messages")!.size).toBe(1);
    expect([...server.tables.get("aster_messages")!.values()][0]!.text).toBe("hi there");
    expect(server.requests.every((request) => request.auth === `Bearer token-${SAM}`)).toBe(true);

    const phone = device(server);
    phone.sync.setSession(session(SAM));
    await phone.sync.pull();
    expect(phone.applied.messages).toEqual([{ threadId: "th1", id: "m1" }]);
    expect(phone.applied.memories).toEqual([{ botId: "koda", path: "MEMORY.md", text: "likes tea" }]);
    // pulled rows are not sent back (no echo)
    expect(phone.sync.pending()).toBe(0);
    // bots and conversations are staged for the next start
    expect((phone.db.prepare("SELECT table_name FROM sync_inbox ORDER BY table_name").all() as Array<{ table_name: string }>).map(r => r.table_name)).toEqual(["aster_bots", "aster_threads"]);
    // the cursor moved: a second pull re-reads at most the overlap, and applying is idempotent
    const before = phone.applied.messages.length;
    await phone.sync.pull();
    expect(phone.applied.messages.length - before).toBeLessThanOrEqual(1);
  });

  it("each person sees only their own rows", async () => {
    const server = fakePostgrest();
    const sam = device(server);
    sam.sync.setSession(session(SAM));
    sam.sync.enqueueMessage("th1", { id: "m1", role: "user", kind: "text", at: 1, text: "sam's secret" });
    await sam.sync.push();
    const kai = device(server);
    kai.sync.setSession(session(KAI));
    await kai.sync.pull();
    expect(kai.applied.messages).toEqual([]);
  });

  it("a refused token keeps the outbox and asks the desktop for a fresh one", async () => {
    const server = fakePostgrest();
    const mac = device(server);
    const rejected = vi.fn();
    mac.sync.onTokenRejected = rejected;
    mac.sync.setSession(session(SAM));
    mac.sync.enqueueMessage("th1", { id: "m1", role: "user", kind: "text", at: 1, text: "hi" });
    server.refuse(true);
    expect(await mac.sync.push()).toBe(0);
    expect(rejected).toHaveBeenCalled();
    expect(mac.sync.pending()).toBe(1);
    // edits while signed out still queue for the same account
    mac.sync.enqueueMessage("th1", { id: "m2", role: "user", kind: "text", at: 2, text: "offline" });
    expect(mac.sync.pending()).toBe(2);
    server.refuse(false);
    mac.sync.setSession(session(SAM));
    expect(await mac.sync.push()).toBe(2);
  });

  it("an expired token is not used; nothing queues before any account is linked", async () => {
    const server = fakePostgrest();
    const mac = device(server);
    mac.sync.enqueueMessage("th1", { id: "m0", role: "user", kind: "text", at: 1, text: "before sign-in" });
    expect(mac.sync.pending()).toBe(0);
    mac.sync.setSession(session(SAM, Date.now() - 1));
    mac.sync.enqueueMessage("th1", { id: "m1", role: "user", kind: "text", at: 1, text: "hi" });
    expect(await mac.sync.push()).toBe(0);
    expect(server.requests).toEqual([]);
  });

  it("first link backfills once per account", () => {
    const server = fakePostgrest();
    const mac = device(server);
    expect(mac.sync.setSession(session(SAM)).firstLink).toBe(true);
    mac.db.prepare("INSERT INTO messages VALUES ('th1', 'm1', ?)").run(JSON.stringify({ id: "m1", role: "user", kind: "text", at: 1, text: "old" }));
    expect(mac.sync.enqueueAllMessages()).toBe(1);
    mac.sync.markBackfilled();
    expect(mac.sync.setSession(session(SAM)).firstLink).toBe(false);
    expect(mac.sync.setSession(session(KAI)).firstLink).toBe(true);
  });
});

describe("restoring bots from other devices at start", () => {
  it("adds missing bots and conversations, never overwrites local ones", () => {
    const db = new DatabaseSync(":memory:");
    const sync = new SupabaseSync({ db, apply: { message: () => {}, memory: () => {} }, fetchImpl: fetch, log: () => {} });
    void sync;
    const stage = (table: string, key: string, payload: object) =>
      db.prepare("INSERT INTO sync_inbox VALUES (?, ?, ?, ?)").run(table, key, SAM, JSON.stringify(payload));
    stage("aster_bots", "remote", { id: "remote", name: "Remote", soul: "s", model_selection: { instanceId: "codex", model: "x" }, record: { id: "remote", name: "Remote", threadId: "rt", cwd: "/elsewhere", alwaysAllow: ["x"] } });
    stage("aster_bots", "koda", { id: "koda", name: "Changed elsewhere", model_selection: {}, record: {} });
    stage("aster_threads", "t9", { id: "t9", bot_id: "koda", record: { id: "t9", threadId: "th9", title: "From phone", resumeCursors: { a: 1 } } });
    stage("aster_threads", "t8", { id: "t8", bot_id: "not-yet", record: { id: "t8" } });
    let saved: Array<Record<string, unknown>> = [];
    const result = mergeStagedRecords({ db, readBots: () => [{ id: "koda", name: "Koda", tasks: [] }], writeBots: (bots) => { saved = bots; } });
    expect(result).toEqual({ bots: 1, threads: 1 });
    expect(saved.find((b) => b.id === "koda")!.name).toBe("Koda");
    const remote = saved.find((b) => b.id === "remote")!;
    expect(remote).toMatchObject({ name: "Remote", resumeCursors: {}, avatarUrl: null, busy: false });
    expect(remote.cwd).toBeUndefined();
    expect(remote.alwaysAllow).toBeUndefined();
    expect((saved.find((b) => b.id === "koda")!.tasks as Array<Record<string, unknown>>)[0]).toMatchObject({ id: "t9", title: "From phone", resumeCursors: {} });
    // the conversation whose bot has not arrived stays staged
    expect((db.prepare("SELECT row_key FROM sync_inbox").all() as Array<{ row_key: string }>).map(r => r.row_key)).toEqual(["t8"]);
  });
});

describe("Supabase tokens never reach engine processes", () => {
  it("the session only arrives as a validated private-port message", () => {
    expect(parseSessionMessage({ type: "other" })).toBeUndefined();
    expect(parseSessionMessage({ type: "aster:supabase-session", session: null })).toEqual({ session: null });
    expect(() => parseSessionMessage({ type: "aster:supabase-session", session: { url: "http://evil.example", anonKey: "k", accessToken: "t", userId: SAM, expiresAt: 1 } })).toThrow();
    expect(parseSessionMessage({ type: "aster:supabase-session", session: { url: "https://abc.supabase.co/", anonKey: "k", accessToken: "t", userId: SAM, expiresAt: 1 } }))
      .toEqual({ session: { url: "https://abc.supabase.co", anonKey: "k", accessToken: "t", userId: SAM, expiresAt: 1 } });
    // the sync glue never puts anything into the environment children inherit
    for (const file of ["./profile-sync.ts", "./supabase-sync.ts"]) {
      expect(readFileSync(new URL(file, import.meta.url), "utf8")).not.toMatch(/process\.env/);
    }
  });

  it("strips every Supabase variable from an engine's environment", () => {
    const env: Record<string, string | undefined> = {
      ASTER_SUPABASE_URL: "https://abc.supabase.co", ASTER_SUPABASE_ANON_KEY: "k", SUPABASE_URL: "u", SUPABASE_ANON_KEY: "k",
      SUPABASE_ACCESS_TOKEN: "t", SUPABASE_SERVICE_ROLE_KEY: "s", ASTER_ACCOUNTS_URL: "a", PATH: "/bin",
    };
    stripWorkspaceCredentialEnv(env);
    expect(env).toEqual({ PATH: "/bin" });
  });
});
