// POST /api/threads/:id/a2ui-action — a person pressed a Button whose action
// is an `event`. This module decides whether the submission is real (the
// message exists, holds that surface, is still open, and the action name is
// one the surface itself declares), records it on the message, and builds the
// user line that carries it back to the agent. Dispatch (a direct turn, a
// queued follow-up, or a room turn addressed to the card's author) stays in
// server/index.ts with the other send paths.
import { A2UI_LIMITS } from "../../shared/a2ui/catalog.ts";
import { a2uiActionEnvelope, formatA2uiActionText } from "../../shared/a2ui/action.ts";
import { clonePlain, type A2uiResolvedAction } from "../../shared/a2ui/surface.ts";
import type { WireMessage } from "../../shared/wire.ts";

type Message = WireMessage;

export interface A2uiActionRequest {
  messageId: string;
  surfaceId: string;
  actionName: string;
  sourceComponentId?: string;
  context: Record<string, unknown>;
  dataModel: Record<string, unknown>;
  userMessage?: string;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");

export function parseA2uiActionRequest(body: unknown): { ok: true; value: A2uiActionRequest } | { ok: false; error: string } {
  if (!isObject(body)) return { ok: false, error: "body must be a JSON object" };
  const { messageId, surfaceId, actionName, sourceComponentId, context, dataModel, userMessage } = body;
  if (typeof messageId !== "string" || !/^[\w-]+$/.test(messageId)) return { ok: false, error: "messageId must be a message id" };
  if (typeof surfaceId !== "string" || !surfaceId || surfaceId.length > A2UI_LIMITS.surfaceIdLength) return { ok: false, error: "surfaceId required" };
  if (typeof actionName !== "string" || !actionName || actionName.length > 64) return { ok: false, error: "actionName required" };
  if (sourceComponentId !== undefined && (typeof sourceComponentId !== "string" || sourceComponentId.length > A2UI_LIMITS.componentIdLength)) {
    return { ok: false, error: "sourceComponentId must be a component id" };
  }
  if (context !== undefined && !isObject(context)) return { ok: false, error: "context must be an object" };
  if (!isObject(dataModel)) return { ok: false, error: "dataModel must be an object" };
  if (bytes(dataModel) > A2UI_LIMITS.dataModelBytes || (context && bytes(context) > A2UI_LIMITS.dataModelBytes)) {
    return { ok: false, error: `the submitted data is larger than ${A2UI_LIMITS.dataModelBytes} bytes` };
  }
  if (userMessage !== undefined && (typeof userMessage !== "string" || userMessage.length > 500)) {
    return { ok: false, error: "userMessage must be a string of at most 500 characters" };
  }
  return {
    ok: true,
    value: {
      messageId,
      surfaceId,
      actionName,
      ...(sourceComponentId ? { sourceComponentId } : {}),
      context: clonePlain(context ?? {}) as Record<string, unknown>,
      dataModel: clonePlain(dataModel) as Record<string, unknown>,
      ...(typeof userMessage === "string" && userMessage.trim() ? { userMessage: userMessage.trim() } : {}),
    },
  };
}

export type A2uiActionResolution =
  | { ok: true; resolved: A2uiResolvedAction; text: string }
  | { ok: false; status: 404 | 409 | 400; error: string };

/** Check a submission against the stored surface and build what to record
 * and send. Pure: the caller persists `resolved` and dispatches `text`. */
export function resolveA2uiAction(
  message: Message | undefined,
  request: A2uiActionRequest,
  options: { now: number; mention?: string },
): A2uiActionResolution {
  const surface = message?.kind === "a2ui" ? message.a2ui : undefined;
  if (!message || !surface) return { ok: false, status: 404, error: "no such interactive card in this conversation" };
  if (surface.surfaceId !== request.surfaceId) return { ok: false, status: 400, error: "that card does not hold this surface" };
  if (surface.deleted) return { ok: false, status: 409, error: "the bot withdrew this card" };
  if (surface.resolvedAction) return { ok: false, status: 409, error: "this card was already submitted" };
  // The renderer may only send back actions the agent declared: an event
  // button with this name (on the named component, when one is named).
  const declared = surface.components.some((component) => {
    if (component.component !== "Button") return false;
    if (request.sourceComponentId && component.id !== request.sourceComponentId) return false;
    const action = component.action as { event?: { name?: unknown } } | undefined;
    return action?.event?.name === request.actionName;
  });
  if (!declared) return { ok: false, status: 400, error: `this card has no "${request.actionName}" action` };
  const resolved: A2uiResolvedAction = {
    actionName: request.actionName,
    ...(request.sourceComponentId ? { sourceComponentId: request.sourceComponentId } : {}),
    context: request.context,
    dataModel: request.dataModel,
    ...(request.userMessage ? { userMessage: request.userMessage } : {}),
    resolvedAt: options.now,
  };
  const sentence = request.userMessage ?? `Submitted “${request.actionName}” from the card.`;
  const text = formatA2uiActionText(options.mention ? `@${options.mention} ${sentence}` : sentence, a2uiActionEnvelope({
    actionName: request.actionName,
    surfaceId: request.surfaceId,
    sourceComponentId: request.sourceComponentId,
    context: request.context,
    dataModel: request.dataModel,
    userMessage: request.userMessage,
    at: options.now,
  }));
  return { ok: true, resolved, text };
}
