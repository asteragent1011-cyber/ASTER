import { Loader2, Mic, MicOff, Phone, PhoneOff, Volume2, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { currentTaskBot, useStore, type Bot } from "@/state/store";
import { useVoiceMode, voiceMode } from "@/lib/voice-mode";
import { retellCall, useRetellCall } from "@/lib/retell-call";
import { cn } from "@/lib/cn";

const STATUS_LABEL: Record<string, string> = {
  listening: "Listening",
  processing: "Thinking",
  speaking: "Speaking",
  error: "Voice unavailable",
  stopped: "Voice mode stopped",
};

/** The chat header phone button. With Retell set up (Settings → Connections)
 * it places a Retell web call; otherwise it starts local voice mode. */
export function VoiceFloatingBar({ bot }: { bot: Bot }) {
  const { state } = useStore();
  return state.config?.retell?.configured ? <RetellCallBar bot={bot} /> : <LocalVoiceBar bot={bot} />;
}

function elapsed(startedAt: number | undefined, now: number): string {
  if (!startedAt) return "";
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

const RETELL_LABEL: Record<string, string> = {
  connecting: "Calling…",
  listening: "Listening",
  speaking: "Speaking",
  ended: "Call ended",
  error: "Call failed",
};

/** A Retell web call: audio runs between this window and Retell; the bar
 * shows state, elapsed time, mute and hang-up. */
function RetellCallBar({ bot: profile }: { bot: Bot }) {
  const bot = currentTaskBot(profile);
  const { state } = useStore();
  const call = useRetellCall();
  const mine = call.botId === bot.id && call.threadId === bot.threadId;
  const status = mine ? call.status : "idle";
  const live = status === "listening" || status === "speaking";
  const active = status === "connecting" || live;
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [live]);

  // an ended call's bar clears itself; a failure stays until dismissed
  useEffect(() => {
    if (status !== "ended") return;
    const timer = window.setTimeout(() => retellCall.dismiss(), 2500);
    return () => window.clearTimeout(timer);
  }, [status]);

  // leaving the chat hangs up rather than leaving a call running unseen
  useEffect(() => () => {
    const current = retellCall.state;
    if (current.botId === bot.id && current.threadId === bot.threadId) retellCall.stop();
  }, [bot.id, bot.threadId]);

  const toggle = () => {
    if (active) {
      retellCall.stop();
      return;
    }
    const variables: Record<string, string> = { bot_name: bot.name };
    const userName = state.config?.profile?.name?.trim();
    if (userName) variables.user_name = userName;
    void retellCall.start({ botId: bot.id, threadId: bot.threadId, variables });
  };

  const label = active ? "End call" : `Call ${bot.name}`;
  return (
    <>
      <button
        type="button"
        onClick={toggle}
        aria-label={label}
        aria-pressed={active}
        title={label}
        data-testid="retell-call-button"
        className={cn(
          "relative flex size-9 items-center justify-center rounded-full transition-colors",
          active ? "bg-accent/20 text-accent" : "text-ink-secondary hover:bg-raised hover:text-ink",
        )}
      >
        {active ? <PhoneOff size={17} /> : <Phone size={17} />}
        {active && <span className="absolute right-1 top-1 size-1.5 rounded-full bg-accent ring-2 ring-app" aria-hidden="true" />}
      </button>

      {/* portalled: the header toolbar's glass makes a fixed child relative to it */}
      {status !== "idle" && createPortal(
        <div
          className="voice-floating-bar pointer-events-auto fixed bottom-5 left-1/2 z-50 flex w-[min(420px,calc(100vw-2rem))] -translate-x-1/2 items-center gap-3 rounded-2xl border border-hairline/60 bg-panel/95 px-3.5 py-2.5 text-ink shadow-2xl shadow-black/35 backdrop-blur-xl"
          role="status"
          aria-live="polite"
          data-voice-floating-bar
          data-retell-call={status}
        >
          <div className={cn("voice-orb flex size-9 shrink-0 items-center justify-center rounded-full", status === "error" ? "bg-danger/15 text-danger" : "bg-accent/15 text-accent")}>
            {status === "connecting" ? <Loader2 size={17} className="animate-spin" /> : status === "speaking" ? <Volume2 size={17} /> : call.muted ? <MicOff size={17} /> : <Mic size={17} />}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-[12px] font-medium text-ink">
              <span>{RETELL_LABEL[status]}</span>
              {live && <span className="tabular-nums text-ink-secondary">{elapsed(call.startedAt, now)}</span>}
              {status === "speaking" && <span className="voice-wave" aria-hidden="true"><i /><i /><i /><i /><i /></span>}
            </div>
            <div className="truncate text-[11px] text-ink-secondary">
              {status === "error" ? call.error : live ? (call.muted ? "You are muted" : status === "speaking" ? `${bot.name} is speaking` : `Talking with ${bot.name}`) : status === "connecting" ? `Connecting to ${bot.name}` : ""}
            </div>
          </div>
          {live && (
            <button type="button" onClick={() => retellCall.toggleMute()} aria-label={call.muted ? "Unmute" : "Mute"} aria-pressed={call.muted} title={call.muted ? "Unmute" : "Mute"} className="flex size-8 shrink-0 items-center justify-center rounded-full text-ink-secondary hover:bg-raised hover:text-ink">
              {call.muted ? <MicOff size={16} /> : <Mic size={16} />}
            </button>
          )}
          {active ? (
            <button type="button" onClick={() => retellCall.stop()} aria-label="End call" title="End call" className="flex size-8 shrink-0 items-center justify-center rounded-full bg-danger/15 text-danger hover:bg-danger/25">
              <PhoneOff size={16} />
            </button>
          ) : (
            <button type="button" onClick={() => retellCall.dismiss()} aria-label="Close" title="Close" className="flex size-8 shrink-0 items-center justify-center rounded-full text-ink-secondary hover:bg-raised hover:text-ink">
              <X size={16} />
            </button>
          )}
        </div>,
        document.body,
      )}
    </>
  );
}

/** Local voice mode: the same controller as the composer mic, so speech
 * travels through the normal ASTER chat pipeline. */
function LocalVoiceBar({ bot: profile }: { bot: Bot }) {
  const bot = currentTaskBot(profile);
  const { state, dispatch } = useStore();
  const voice = useVoiceMode();
  const [transcript, setTranscript] = useState("");
  const active = voice.botId === bot.id && voice.threadId === bot.threadId;
  const running = active && !["idle", "stopped", "error"].includes(voice.status);
  const visible = active && voice.status !== "idle";
  const status = active ? voice.status : "idle";
  // without a voice provider, voice mode answers with this computer's voice
  const supported = (Boolean(state.config?.tts?.configured) &&
    (state.config?.tts?.ready !== false || Boolean(bot.voice))) ||
    typeof window.speechSynthesis !== "undefined";

  const start = useCallback(() => {
    setTranscript("");
    voiceMode.start({
      botId: bot.id,
      threadId: bot.threadId,
      onTranscript: setTranscript,
      submit: (text) => {
        setTranscript(text);
        dispatch({ type: "send", botId: bot.id, text, sendId: crypto.randomUUID(), threadId: bot.threadId });
      },
    });
  }, [bot.id, bot.threadId, dispatch]);

  const toggle = () => {
    if (running || status === "speaking" || status === "processing") {
      voiceMode.stop();
      return;
    }
    start();
  };

  useEffect(() => {
    if (!active) return;
    if (voice.status === "stopped" || voice.status === "error") return;
    if (voice.transcript) setTranscript(voice.transcript);
  }, [active, voice.status, voice.transcript]);

  return (
    <>
      <button
        type="button"
        onClick={toggle}
        aria-label={running ? "Stop voice mode" : "Start voice mode"}
        aria-pressed={running}
        title={running ? "Stop voice mode" : "Start voice mode"}
        className={cn(
          "relative flex size-9 items-center justify-center rounded-full transition-colors",
          running ? "bg-accent/20 text-accent" : "text-ink-secondary hover:bg-raised hover:text-ink",
        )}
      >
        {running ? <PhoneOff size={17} /> : <Phone size={17} />}
        {running && <span className="absolute right-1 top-1 size-1.5 rounded-full bg-accent ring-2 ring-app" aria-hidden="true" />}
      </button>

      {visible && createPortal(
        <div
          className="voice-floating-bar pointer-events-auto fixed bottom-5 left-1/2 z-50 flex w-[min(420px,calc(100vw-2rem))] -translate-x-1/2 items-center gap-3 rounded-2xl border border-hairline/60 bg-panel/95 px-3.5 py-2.5 text-ink shadow-2xl shadow-black/35 backdrop-blur-xl"
          role="status"
          aria-live="polite"
          data-voice-floating-bar
        >
          <div className={cn("voice-orb flex size-9 shrink-0 items-center justify-center rounded-full", status === "error" ? "bg-danger/15 text-danger" : "bg-accent/15 text-accent")}>
            {status === "processing" ? <Loader2 size={17} className="animate-spin" /> : status === "speaking" ? <Volume2 size={17} /> : <Mic size={17} />}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-[12px] font-medium text-ink">
              <span>{STATUS_LABEL[status] ?? "Voice mode"}</span>
              {status !== "error" && <span className="voice-wave" aria-hidden="true"><i /><i /><i /><i /><i /></span>}
            </div>
            <div className="truncate text-[11px] text-ink-secondary">
              {voice.error ?? (transcript || (supported ? "Speak naturally to ASTER" : "Set up a voice to hear ASTER"))}
            </div>
          </div>
          <button type="button" onClick={() => voiceMode.stop()} aria-label="Stop voice mode" title="Stop voice mode" className="flex size-8 shrink-0 items-center justify-center rounded-full text-ink-secondary hover:bg-raised hover:text-ink">
            <X size={16} />
          </button>
        </div>,
        document.body,
      )}
    </>
  );
}
