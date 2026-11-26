// How a submitted A2UI action travels back to the agent as an ordinary user
// line, so every engine (and every queue, restart and room route) carries it
// unchanged: one human sentence, then the protocol's renderer-to-agent
// `action` message in an ```a2ui-action fence. The renderer shows only the
// sentence; the model reads the exact submitted values.
import { A2UI_VERSION } from "./catalog.ts";

export interface A2uiActionEnvelope {
  version: "1.0";
  action: {
    name: string;
    surfaceId: string;
    sourceComponentId: string;
    timestamp: string;
    context: Record<string, unknown>;
    userMessage?: string;
  };
  /** The surface's full data model at submission (A2UI sendDataModel). */
  dataModel: Record<string, unknown>;
}

const FENCE = "```a2ui-action";

export function formatA2uiActionText(sentence: string, envelope: A2uiActionEnvelope): string {
  return `${sentence.trim()}\n\n${FENCE}\n${JSON.stringify(envelope)}\n\`\`\``;
}

export function a2uiActionEnvelope(input: {
  actionName: string;
  surfaceId: string;
  sourceComponentId?: string;
  context?: Record<string, unknown>;
  dataModel: Record<string, unknown>;
  userMessage?: string;
  at: number;
}): A2uiActionEnvelope {
  return {
    version: A2UI_VERSION,
    action: {
      name: input.actionName,
      surfaceId: input.surfaceId,
      sourceComponentId: input.sourceComponentId ?? "",
      timestamp: new Date(input.at).toISOString(),
      context: input.context ?? {},
      ...(input.userMessage ? { userMessage: input.userMessage } : {}),
    },
    dataModel: input.dataModel,
  };
}

/** Split a user line into what a person reads and the action it carries. */
export function splitA2uiActionText(text: string): { visible: string; action?: A2uiActionEnvelope } {
  const at = text.indexOf(`\n\n${FENCE}\n`);
  if (at === -1) return { visible: text };
  const body = text.slice(at + FENCE.length + 3);
  const end = body.lastIndexOf("\n```");
  if (end === -1) return { visible: text };
  try {
    const action = JSON.parse(body.slice(0, end)) as A2uiActionEnvelope;
    if (action?.version !== A2UI_VERSION || typeof action.action?.name !== "string") return { visible: text };
    return { visible: text.slice(0, at), action };
  } catch {
    return { visible: text };
  }
}
