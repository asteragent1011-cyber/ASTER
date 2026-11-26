// Store glue for A2UI surfaces: validate a render request against the
// surfaces already in a conversation, append a kind "a2ui" message per new
// surface, and patch the stored message of each updated one. Appends and
// patches go through the store, so SQLite (messages.db) and the SSE stream
// (`message` / `message.patch` frames) see every change.
import { a2uiFallbackText, type A2uiSurface } from "../../shared/a2ui/surface.ts";
import type { WireMessage } from "../../shared/wire.ts";
import {
  normalizeA2uiPayload,
  validateA2uiPayload,
  type A2uiValidation,
  type A2uiValidationIssue,
} from "./validator.ts";

type Message = WireMessage;

export interface A2uiSurfaceStore {
  messagesFor(threadId: string): Message[];
  appendMessage(threadId: string, message: Omit<Message, "id" | "at">): Message;
  patchMessage(threadId: string, messageId: string, patch: Partial<Message>): Message | null;
}

export type RenderA2uiResult =
  | { ok: true; created: Array<{ surfaceId: string; messageId: string }>; updated: Array<{ surfaceId: string; messageId: string }> }
  | { ok: false; errors: A2uiValidationIssue[] };

/** The newest stored message holding `surfaceId` in this conversation. */
export function findA2uiSurfaceMessage(store: Pick<A2uiSurfaceStore, "messagesFor">, threadId: string, surfaceId: string): Message | undefined {
  const messages = store.messagesFor(threadId);
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]!;
    if (message.kind === "a2ui" && message.a2ui?.surfaceId === surfaceId) return message;
  }
  return undefined;
}

/** Fenced blocks cannot be corrected mid-turn the way a tool call can, and
 * models reuse ids like "main" between replies: a createSurface whose id is
 * taken is moved to the next free "<id>-2", "<id>-3"… together with every
 * other message of the same block that names it. */
export function renameTakenSurfaceIds(input: unknown, taken: (surfaceId: string) => boolean): unknown {
  const normalized = normalizeA2uiPayload(input);
  if (!normalized.ok) return input;
  const renames = new Map<string, string>();
  for (const raw of normalized.messages) {
    const create = (raw as { createSurface?: { surfaceId?: unknown } } | null)?.createSurface;
    const id = create?.surfaceId;
    if (typeof id !== "string" || !taken(id) || renames.has(id)) continue;
    let n = 2;
    while (taken(`${id}-${n}`)) n += 1;
    renames.set(id, `${id}-${n}`);
  }
  if (!renames.size) return normalized.messages;
  return normalized.messages.map((raw) => {
    if (!raw || typeof raw !== "object") return raw;
    const out: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
    for (const [key, body] of Object.entries(out)) {
      if (key === "version" || !body || typeof body !== "object") continue;
      const surfaceId = (body as { surfaceId?: unknown }).surfaceId;
      if (typeof surfaceId === "string" && renames.has(surfaceId)) out[key] = { ...body, surfaceId: renames.get(surfaceId) };
    }
    return out;
  });
}

/** Validate a render request against this conversation without writing. */
export function checkA2ui(
  store: Pick<A2uiSurfaceStore, "messagesFor">,
  threadId: string,
  input: unknown,
  options: { renameTakenIds?: boolean } = {},
): A2uiValidation {
  const existing = (surfaceId: string): A2uiSurface | undefined => findA2uiSurfaceMessage(store, threadId, surfaceId)?.a2ui;
  const payload = options.renameTakenIds ? renameTakenSurfaceIds(input, (id) => Boolean(existing(id))) : input;
  return validateA2uiPayload(payload, { existingSurface: existing });
}

export function renderA2ui(
  store: A2uiSurfaceStore,
  threadId: string,
  input: unknown,
  options: { from?: Message["from"]; turnId?: string; renameTakenIds?: boolean } = {},
): RenderA2uiResult {
  const validation = checkA2ui(store, threadId, input, options);
  if (!validation.ok) return validation;
  const created: Array<{ surfaceId: string; messageId: string }> = [];
  const updated: Array<{ surfaceId: string; messageId: string }> = [];
  for (const [surfaceId, surface] of validation.surfaces) {
    const stored = findA2uiSurfaceMessage(store, threadId, surfaceId);
    if (stored) {
      const patched = store.patchMessage(threadId, stored.id, { a2ui: surface, text: a2uiFallbackText(surface) });
      if (patched) updated.push({ surfaceId, messageId: patched.id });
      continue;
    }
    // A surface created and deleted inside one request never showed: skip it.
    if (surface.deleted) continue;
    const message = store.appendMessage(threadId, {
      role: "bot",
      kind: "a2ui",
      a2ui: surface,
      text: a2uiFallbackText(surface),
      ...(options.from ? { from: options.from } : {}),
      ...(options.turnId ? { turnId: options.turnId } : {}),
    });
    created.push({ surfaceId, messageId: message.id });
  }
  return { ok: true, created, updated };
}
