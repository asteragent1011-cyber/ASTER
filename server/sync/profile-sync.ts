// Glue between this profile's harness and SupabaseSync: local write hooks,
// the desktop's private session messages, and applying pulled rows.
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

import { writeFileAtomic } from "../atomic.ts";
import { DATA_DIR } from "../config.ts";
import { hasMessage, indexedMemoryFiles, insertMessage, messageDatabase, onMemoryWrite, onMessageWrite } from "../message-db.ts";
import { onBotsSaved, type BotRecord, type Message } from "../store.ts";
import { syncMemoryIndex, workspaceDir } from "../workspace.ts";
import { mergeStagedRecords, SupabaseSync, type SyncSession } from "./supabase-sync.ts";

const SESSION_MESSAGE = "aster:supabase-session";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Validate the desktop's private session message. Anything malformed is
 * refused; `{ session: null }` means signed out (stop syncing). */
export function parseSessionMessage(raw: unknown): { session: SyncSession | null } | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const message = raw as Record<string, unknown>;
  if (message.type !== SESSION_MESSAGE) return undefined;
  if (message.session === null) return { session: null };
  const session = message.session as Record<string, unknown> | undefined;
  let url = "";
  try {
    const parsed = new URL(String(session?.url ?? ""));
    const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname);
    if (parsed.protocol === "https:" || (parsed.protocol === "http:" && loopback)) url = parsed.origin;
  } catch {
    url = "";
  }
  const text = (value: unknown, max: number) => typeof value === "string" && value.length > 0 && value.length <= max && !/\s/.test(value) ? value : "";
  const anonKey = text(session?.anonKey, 4096);
  const accessToken = text(session?.accessToken, 16_384);
  const userId = typeof session?.userId === "string" && UUID.test(session.userId) ? session.userId : "";
  const expiresAt = Number(session?.expiresAt);
  if (!url || !anonKey || !accessToken || !userId || !Number.isFinite(expiresAt)) {
    throw new Error("invalid sync session");
  }
  return { session: { url, anonKey, accessToken, userId, expiresAt } };
}

/** Before the Store loads bots.json: add bots and conversations other
 * devices created (staged by the last pull). */
export function mergeStagedBotsAtBoot(): void {
  const file = join(DATA_DIR, "bots.json");
  try {
    const merged = mergeStagedRecords({
      db: messageDatabase(),
      readBots: () => {
        try {
          return JSON.parse(readFileSync(file, "utf8"));
        } catch {
          return [];
        }
      },
      writeBots: (bots) => writeFileAtomic(file, JSON.stringify(bots, null, 2), { mode: 0o600 }),
    });
    if (merged.bots || merged.threads) {
      console.log(`[sync] restored ${merged.bots} bot(s) and ${merged.threads} conversation(s) from other devices`);
    }
  } catch (error) {
    console.warn(`[sync] could not merge synced bots: ${(error as Error).message}`);
  }
}

/** Write a pulled memory file unless this Mac changed it more recently. */
export function applyPulledMemory(botId: string, path: string, text: string | null, updatedAt: number): void {
  const file = join(workspaceDir(botId), path);
  if (!file.startsWith(workspaceDir(botId) + "/")) return;
  if (existsSync(file)) {
    const local = statSync(file);
    if (local.mtimeMs > updatedAt) return;
    if (text !== null && readFileSync(file, "utf8") === text) return;
  }
  // Deletions from other devices are not applied: local data is never
  // removed by sync, only added or brought up to date.
  if (text === null) return;
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileAtomic(file, text, { mode: 0o600 });
}

let sync: SupabaseSync | null = null;
let pendingSession: { session: SyncSession | null } | null = null;
let readBots: () => BotRecord[] = () => [];
let askForFreshSession: () => void = () => {};

function readMemory(botId: string, path: string): string | null {
  try {
    return readFileSync(join(workspaceDir(botId), path), "utf8");
  } catch {
    return null;
  }
}

/** Send everything this profile already has, once per account. */
function backfill(engine: SupabaseSync): void {
  const bots = readBots();
  engine.enqueueBots(bots as unknown as Array<Record<string, unknown>>);
  engine.enqueueAllMessages();
  for (const bot of bots) {
    try {
      syncMemoryIndex(bot.id);
    } catch {
      // indexing problems never stop sync
    }
    for (const file of indexedMemoryFiles(bot.id)) {
      const text = readMemory(bot.id, file.path);
      if (text !== null) engine.enqueueMemory(bot.id, file.path, text);
    }
  }
  engine.markBackfilled();
}

function applySession(engine: SupabaseSync, update: { session: SyncSession | null }): void {
  const { firstLink } = engine.setSession(update.session);
  if (!update.session) return;
  if (firstLink) backfill(engine);
  void engine.sync();
}

/** Called from the private parent-port handler; true when it was ours. */
export function receiveSyncMessage(raw: unknown): boolean {
  const update = parseSessionMessage(raw);
  if (!update) return false;
  if (sync) applySession(sync, update);
  else pendingSession = update;
  return true;
}

/** Start sync once the Store is loaded. Hooks every local write. */
export function startProfileSync(options: { bots: () => BotRecord[]; requestSession: () => void }): SupabaseSync {
  readBots = options.bots;
  askForFreshSession = options.requestSession;
  const engine = new SupabaseSync({
    db: messageDatabase(),
    apply: {
      message: (threadId, message) => {
        if (!hasMessage(threadId, String(message.id))) insertMessage(threadId, message as unknown as Message);
      },
      memory: applyPulledMemory,
    },
  });
  engine.onTokenRejected = () => askForFreshSession();
  onMessageWrite((threadId, message) => engine.enqueueMessage(threadId, message as unknown as Record<string, unknown>));
  onMemoryWrite((botId, path, removed) => engine.enqueueMemory(botId, path, removed ? null : readMemory(botId, path)));
  onBotsSaved((bots) => engine.enqueueBots(bots as unknown as Array<Record<string, unknown>>));
  sync = engine;
  engine.start();
  if (pendingSession) {
    applySession(engine, pendingSession);
    pendingSession = null;
  }
  return engine;
}

export function stopProfileSync(): void {
  sync?.stop();
}
