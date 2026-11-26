// Composer dictation, Wispr Flow style: press the mic, talk, press it again
// (or Esc) and the words are in the message box — streamed in while you
// speak, cleaned up by the main process (electron/dictation-cleanup.mjs),
// and never sent for you. Hands-free conversation stays in voice mode
// (lib/voice-mode, the chat header's phone button).
//
// The desktop app records through the native speech helper (Parakeet or
// Apple Speech, Settings → Dictation); a browser falls back to the Web
// Speech API.
import { useSyncExternalStore } from "react";
import { voiceMode } from "./voice-mode";

export type DictationStatus = "idle" | "listening" | "finishing" | "error";
export type DictationErrorCode = "permission" | "dictation-disabled" | "unsupported" | "failed";

export type DictationSnapshot = {
  status: DictationStatus;
  /** Which composer owns the session (its draft id). */
  owner?: string;
  error?: DictationErrorCode;
};

type BrowserRecognition = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: { results: ArrayLike<{ 0: { transcript: string } }> }) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};

type StartOptions = {
  owner: string;
  /** The whole transcript so far, each time it changes. */
  onText: (text: string) => void;
};

/** How long a finishing session may take to deliver its final text. */
const FINISH_TIMEOUT_MS = 20_000;

export function dictationErrorCode(reason: string | undefined): DictationErrorCode {
  if (reason === "speech-not-authorized" || reason === "mic-not-authorized") return "permission";
  if (reason === "dictation-disabled") return "dictation-disabled";
  if (reason === "unsupported-platform") return "unsupported";
  return "failed";
}

class ComposerDictation {
  private snapshot: DictationSnapshot = { status: "idle" };
  private watchers = new Set<() => void>();
  private cleanup: (() => void) | null = null;
  private finishTimer: ReturnType<typeof setTimeout> | null = null;
  private recognition: BrowserRecognition | null = null;

  subscribe = (fn: () => void) => {
    this.watchers.add(fn);
    return () => this.watchers.delete(fn);
  };

  get state() {
    return this.snapshot;
  }

  private set(next: DictationSnapshot) {
    this.snapshot = next;
    for (const watcher of Array.from(this.watchers)) watcher();
  }

  private end(error?: DictationErrorCode) {
    if (this.finishTimer) clearTimeout(this.finishTimer);
    this.finishTimer = null;
    const cleanup = this.cleanup;
    this.cleanup = null;
    this.recognition = null;
    cleanup?.();
    this.set(error ? { status: "error", owner: this.snapshot.owner, error } : { status: "idle" });
  }

  start(options: StartOptions): void {
    if (this.snapshot.status === "listening" || this.snapshot.status === "finishing") this.cancel();
    // One microphone session at a time: dictation replaces a voice turn.
    voiceMode.stop();
    this.set({ status: "listening", owner: options.owner });

    const bridge = typeof window === "undefined" ? undefined : window.ogb;
    if (bridge?.speechStart && bridge.onSpeechTranscript && bridge.onSpeechEnd) {
      const offText = bridge.onSpeechTranscript((line) => {
        if (typeof line.text === "string" && this.snapshot.owner === options.owner) options.onText(line.text);
      });
      const offEnd = bridge.onSpeechEnd(({ code, reason }) => {
        if (this.snapshot.owner !== options.owner) return;
        this.end(code === 0 ? undefined : dictationErrorCode(reason));
      });
      this.cleanup = () => {
        offText();
        offEnd();
      };
      // No endpoint: dictation listens until the person stops it.
      void bridge.speechStart().catch(() => this.end("failed"));
      return;
    }

    const Constructor = typeof window === "undefined" ? undefined : ((window as unknown as { SpeechRecognition?: new () => BrowserRecognition; webkitSpeechRecognition?: new () => BrowserRecognition }).SpeechRecognition
      ?? (window as unknown as { webkitSpeechRecognition?: new () => BrowserRecognition }).webkitSpeechRecognition);
    if (!Constructor) {
      this.end("unsupported");
      return;
    }
    const recognition = new Constructor();
    this.recognition = recognition;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = navigator.language || "en-US";
    recognition.onresult = (event) => {
      let text = "";
      for (let i = 0; i < event.results.length; i += 1) text += event.results[i]?.[0]?.transcript ?? "";
      options.onText(text.trim());
    };
    recognition.onerror = (event) => {
      if (event.error === "no-speech" || event.error === "aborted") return;
      this.end(event.error === "not-allowed" ? "permission" : "failed");
    };
    recognition.onend = () => {
      if (this.snapshot.owner === options.owner && this.snapshot.status !== "idle") this.end();
    };
    this.cleanup = () => {
      recognition.onend = null;
      recognition.abort();
    };
    try {
      recognition.start();
    } catch {
      this.end("failed");
    }
  }

  /** Stop listening and keep everything said so far (the final pass lands). */
  finish(): void {
    if (this.snapshot.status !== "listening") return;
    this.set({ ...this.snapshot, status: "finishing" });
    if (this.recognition) {
      this.recognition.stop();
      return;
    }
    const bridge = window.ogb;
    if (bridge?.speechFinish) void bridge.speechFinish();
    else void bridge?.speechStop?.().then(() => this.end());
    this.finishTimer = setTimeout(() => {
      void window.ogb?.speechStop?.();
      this.end();
    }, FINISH_TIMEOUT_MS);
  }

  /** Abandon the session; text already in the box stays. */
  cancel(): void {
    if (this.snapshot.status === "idle" || this.snapshot.status === "error") return;
    if (!this.recognition) void window.ogb?.speechStop?.();
    this.end();
  }

  /** A composer unmounting stops only its own session. */
  cancelIfOwner(owner: string): void {
    if (this.snapshot.owner === owner) this.cancel();
  }

  dismissError(): void {
    if (this.snapshot.status === "error") this.set({ status: "idle" });
  }
}

export const composerDictation = new ComposerDictation();

export function useComposerDictation(): DictationSnapshot {
  return useSyncExternalStore(composerDictation.subscribe, () => composerDictation.state, () => composerDictation.state);
}

/** The box's text with a transcript appended after what was already there. */
export function withDictation(base: string, transcript: string): string {
  const spoken = transcript.trim();
  if (!spoken) return base;
  if (!base.trim()) return spoken;
  return /\s$/.test(base) ? base + spoken : `${base} ${spoken}`;
}
