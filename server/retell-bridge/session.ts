// One Retell call on Retell's custom-LLM WebSocket protocol
// (https://docs.retellai.com/api-references/llm-websocket): Retell sends the
// live transcript and asks for the agent's next line; ASTER answers by running
// a real turn on the caller's bot (with its memory, web search and tools) and
// streams the reply back as speech-ready text.
//
// Phone rules: answer fast (a short "one moment" if the bot is slow to start),
// keep it short, never speak markdown, and drop an answer the moment the
// caller says something new.

/** A turn source: streams the bot's reply text for one caller utterance. */
export interface VoiceAnswerer {
  answer(utterance: string, signal: AbortSignal, onText: (chunk: string) => void): Promise<void>;
}

interface TranscriptLine {
  role?: unknown;
  content?: unknown;
}

const FILLER_AFTER_MS = 1_400;
const FILLER = "One moment.";
/** Roughly 25 seconds of speech: anything longer belongs in the chat. */
const MAX_SPOKEN_CHARS = 420;
const REMINDER = "Are you still there?";

/** Make model text sayable: no markdown, code, tables, links or long lists. */
export function spokenText(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/^\s*\|.*\|\s*$/gm, "")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*(?:[-*+•]|\d+[.)])\s+/gm, "")
    .replace(/[*_~]{1,3}([^*_~\n]+)[*_~]{1,3}/g, "$1")
    .replace(/[*#|>]+/g, "")
    .replace(/[ \t]*\n+[ \t]*/g, " ")
    .replace(/\s{2,}/g, " ");
}

/** The caller's latest words: user lines after the agent last spoke. */
export function latestUtterance(transcript: unknown): string {
  if (!Array.isArray(transcript)) return "";
  const lines = transcript as TranscriptLine[];
  const out: string[] = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (line.role === "agent") break;
    if (line.role === "user" && typeof line.content === "string" && line.content.trim()) out.unshift(line.content.trim());
  }
  return out.join(" ").slice(0, 2_000);
}

export class RetellLlmSession {
  private current: { id: number; abort: AbortController } | null = null;
  private readonly send: (message: Record<string, unknown>) => void;
  private readonly answerer: VoiceAnswerer;
  private readonly greeting: string;
  private readonly log: (line: string) => void;
  private readonly fillerAfterMs: number;

  constructor(options: {
    send: (message: Record<string, unknown>) => void;
    answerer: VoiceAnswerer;
    /** First words when the call connects; "" waits for the caller. */
    greeting?: string;
    log?: (line: string) => void;
    fillerAfterMs?: number;
  }) {
    this.send = options.send;
    this.answerer = options.answerer;
    this.greeting = options.greeting ?? "";
    this.log = options.log ?? (() => {});
    this.fillerAfterMs = options.fillerAfterMs ?? FILLER_AFTER_MS;
  }

  open(): void {
    this.send({ response_type: "config", config: { auto_reconnect: true, call_details: false } });
    this.send({ response_type: "response", response_id: 0, content: this.greeting, content_complete: true });
  }

  close(): void {
    this.current?.abort.abort();
    this.current = null;
  }

  receive(raw: string): void {
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    switch (event.interaction_type) {
      case "ping_pong":
        this.send({ response_type: "ping_pong", timestamp: typeof event.timestamp === "number" ? event.timestamp : Date.now() });
        return;
      case "reminder_required":
        if (typeof event.response_id === "number") {
          this.current?.abort.abort();
          this.current = null;
          this.send({ response_type: "response", response_id: event.response_id, content: REMINDER, content_complete: true });
        }
        return;
      case "response_required":
        if (typeof event.response_id === "number") void this.respond(event.response_id, latestUtterance(event.transcript));
        return;
      default:
        // update_only, call_details: nothing to say
    }
  }

  private async respond(id: number, utterance: string): Promise<void> {
    // A newer request replaces the old one; its answer is never spoken.
    this.current?.abort.abort();
    const abort = new AbortController();
    this.current = { id, abort };
    const live = () => this.current?.id === id && !abort.signal.aborted;
    if (!utterance) {
      this.send({ response_type: "response", response_id: id, content: "", content_complete: true });
      return;
    }
    let spoken = 0;
    let saidAnything = false;
    let pending = "";
    const filler = setTimeout(() => {
      if (!live() || saidAnything) return;
      saidAnything = true;
      this.send({ response_type: "response", response_id: id, content: `${FILLER} `, content_complete: false });
    }, this.fillerAfterMs);
    const flush = (final: boolean) => {
      if (!live()) return;
      // Speak whole sentences as they arrive; hold a partial one until it ends.
      const cut = final ? pending.length : Math.max(pending.lastIndexOf(". "), pending.lastIndexOf("? "), pending.lastIndexOf("! "), pending.lastIndexOf("\n")) + 1;
      if (cut <= 0) return;
      let chunk = spokenText(pending.slice(0, cut)).trim();
      pending = pending.slice(cut);
      if (spoken + chunk.length > MAX_SPOKEN_CHARS) {
        chunk = chunk.slice(0, Math.max(0, MAX_SPOKEN_CHARS - spoken));
        const end = Math.max(chunk.lastIndexOf(". "), chunk.lastIndexOf("? "), chunk.lastIndexOf("! "));
        chunk = (end > 0 ? chunk.slice(0, end + 1) : chunk).trim();
        abort.abort(); // enough for the phone; the full answer stays in the chat
      }
      if (!chunk.trim()) return;
      spoken += chunk.length;
      saidAnything = true;
      this.send({ response_type: "response", response_id: id, content: `${chunk} `, content_complete: false });
    };
    try {
      await this.answerer.answer(utterance, abort.signal, (text) => {
        if (!live()) return;
        pending += text;
        flush(false);
      });
    } catch (error) {
      this.log(`[Retell] voice turn failed: ${(error as Error).message}`);
      if (this.current?.id === id) {
        pending = "";
        this.send({ response_type: "response", response_id: id, content: "Sorry, I couldn't get that done just now.", content_complete: true });
        clearTimeout(filler);
        return;
      }
    } finally {
      clearTimeout(filler);
    }
    if (this.current?.id !== id) return;
    if (!abort.signal.aborted) flush(true);
    if (!saidAnything) this.send({ response_type: "response", response_id: id, content: "I don't have an answer for that.", content_complete: true });
    else this.send({ response_type: "response", response_id: id, content: "", content_complete: true });
  }
}
