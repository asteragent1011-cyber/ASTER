// Fenced ```a2ui blocks in assistant text: the engine-agnostic way to draw a
// surface. Any engine that can write markdown (Claude Code, Codex, ACP/Kiro,
// Ollama, HTTP models) can emit one; the harness lifts each block out of the
// reply text and renders it as its own transcript message.

const A2UI_FENCE = /^[ \t]*```a2ui[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```[ \t]*$/gm;

export interface ExtractedA2ui {
  /** The reply with every a2ui block removed. */
  text: string;
  /** The raw JSON body of each block, in order. */
  blocks: string[];
}

export function extractA2uiFences(text: string): ExtractedA2ui {
  if (!text.includes("```a2ui")) return { text, blocks: [] };
  const blocks: string[] = [];
  const stripped = text.replace(A2UI_FENCE, (_match, body: string) => {
    blocks.push(body);
    return "";
  });
  if (!blocks.length) return { text, blocks };
  return { text: stripped.replace(/\n{3,}/g, "\n\n").trim(), blocks };
}

/** Put a block that could not be rendered back into the reply as a plain
 * fence, so the person still sees what the bot tried to show. */
export function restoreA2uiFence(text: string, block: string): string {
  const fence = `\`\`\`json\n${block}\n\`\`\``;
  return text ? `${text}\n\n${fence}` : fence;
}
