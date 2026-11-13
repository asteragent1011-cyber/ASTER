import { beforeEach, describe, expect, it, vi } from "vitest";

import { Speaker } from "./index";

class FakeAudio {
  static latest: FakeAudio | null = null;

  src: string;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  pause = vi.fn();
  play = vi.fn(async () => {});

  constructor(src: string) {
    this.src = src;
    FakeAudio.latest = this;
  }
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("Speaker lifecycle", () => {
  beforeEach(() => {
    FakeAudio.latest = null;
    vi.restoreAllMocks();
    vi.stubGlobal("Audio", FakeAudio);
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:voice-test");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  });

  it("settles an in-progress speak when stop interrupts audio", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) =>
        String(input).endsWith("/prepare")
          ? json({ ready: true, utterances: ["Hello there."] })
          : new Response(new Blob(["mp3"]), { status: 200 }),
      ),
    );
    const speaker = new Speaker();
    const speaking = speaker.speak("Hello there.");
    await vi.waitFor(() => expect(FakeAudio.latest).not.toBeNull());

    speaker.stop();

    await expect(speaking).resolves.toBeUndefined();
    expect(FakeAudio.latest!.pause).toHaveBeenCalled();
    expect(speaker.state).toEqual({ status: "idle" });
  });

  it("aborts preparation when stopped instead of leaving a request alive", async () => {
    let signal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((_input: string | URL | Request, init?: RequestInit) => {
        signal = init?.signal ?? undefined;
        return new Promise<Response>((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        });
      }),
    );
    const speaker = new Speaker();
    const speaking = speaker.speak("A long response");

    speaker.stop();

    await expect(speaking).resolves.toBeUndefined();
    expect(signal?.aborted).toBe(true);
    expect(speaker.state).toEqual({ status: "idle" });
  });

  it("passes a per-bot voice through preparation and synthesis", async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)));
        return String(input).endsWith("/prepare")
          ? json({ ready: true, utterances: ["Distinct voice."] })
          : new Response(new Blob(["mp3"]), { status: 200 });
      }),
    );
    const speaker = new Speaker();
    const speaking = speaker.speak("Distinct voice.", { voiceId: "voice-bot" });
    await vi.waitFor(() => expect(FakeAudio.latest).not.toBeNull());
    FakeAudio.latest!.onended?.();
    await speaking;

    expect(bodies).toEqual([
      { text: "Distinct voice.", voiceId: "voice-bot" },
      { text: "Distinct voice.", voiceId: "voice-bot" },
    ]);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:voice-test");
  });
});

describe("Speaker without a voice provider", () => {
  class FakeUtterance {
    static latest: FakeUtterance | null = null;
    voice: unknown = null;
    onstart: (() => void) | null = null;
    onend: (() => void) | null = null;
    onerror: ((event: { error: string }) => void) | null = null;
    constructor(public text: string) { FakeUtterance.latest = this; }
  }

  beforeEach(() => {
    FakeUtterance.latest = null;
    vi.restoreAllMocks();
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) =>
      String(input).endsWith("/prepare")
        ? json({ ready: false, utterances: ["Hi there."] })
        : new Response(null, { status: 500 })));
  });

  it("falls back to the system voice when asked, instead of staying silent", async () => {
    const synth = { speak: vi.fn(() => { FakeUtterance.latest?.onstart?.(); FakeUtterance.latest?.onend?.(); }), cancel: vi.fn(), getVoices: () => [] };
    vi.stubGlobal("window", { speechSynthesis: synth, SpeechSynthesisUtterance: FakeUtterance });
    const speaker = new Speaker();

    await speaker.speak("Hi there.", { botId: "bot", systemVoiceFallback: true });

    expect(synth.speak).toHaveBeenCalledTimes(1);
    expect(FakeUtterance.latest?.text).toBe("Hi there.");
    expect(speaker.state).toEqual({ status: "idle" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps reporting the setup error without the fallback", async () => {
    const synth = { speak: vi.fn(), cancel: vi.fn(), getVoices: () => [] };
    vi.stubGlobal("window", { speechSynthesis: synth, SpeechSynthesisUtterance: FakeUtterance });
    const speaker = new Speaker();

    await speaker.speak("Hi there.");

    expect(synth.speak).not.toHaveBeenCalled();
    expect(speaker.state.error).toMatch(/Set up a voice provider/);
  });
});

describe("external voice claims", () => {
  beforeEach(() => {
    FakeAudio.latest = null;
    vi.restoreAllMocks();
    vi.stubGlobal("Audio", FakeAudio);
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:voice-test");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  });

  it("a new claim pauses the previous holder, and a stale release cannot clear the newer claim", () => {
    const speaker = new Speaker();
    const first = vi.fn();
    const releaseFirst = speaker.claimExternalVoice(first);
    const second = vi.fn();

    speaker.claimExternalVoice(second);

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
    releaseFirst();
    speaker.stop();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("a stale release cannot clear a newer claim that reuses the same callback", () => {
    const speaker = new Speaker();
    const pause = vi.fn();
    const releaseFirst = speaker.claimExternalVoice(pause);

    speaker.claimExternalVoice(pause);

    expect(pause).toHaveBeenCalledTimes(1);
    releaseFirst();
    speaker.stop();
    expect(pause).toHaveBeenCalledTimes(2);
  });

  it("starting an utterance pauses the holder — call mode takes the voice", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) =>
        String(input).endsWith("/prepare")
          ? json({ ready: true, utterances: ["Incoming."] })
          : new Response(new Blob(["mp3"]), { status: 200 }),
      ),
    );
    const speaker = new Speaker();
    const pause = vi.fn();
    speaker.claimExternalVoice(pause);

    const speaking = speaker.speak("Incoming.");

    expect(pause).toHaveBeenCalledTimes(1);
    speaker.stop();
    await speaking;
  });

  it("claiming during an utterance stops the utterance — a note takes the voice", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) =>
        String(input).endsWith("/prepare")
          ? json({ ready: true, utterances: ["Talking."] })
          : new Response(new Blob(["mp3"]), { status: 200 }),
      ),
    );
    const speaker = new Speaker();
    const speaking = speaker.speak("Talking.");
    await vi.waitFor(() => expect(FakeAudio.latest).not.toBeNull());

    speaker.claimExternalVoice(vi.fn());

    await expect(speaking).resolves.toBeUndefined();
    expect(FakeAudio.latest!.pause).toHaveBeenCalled();
    expect(speaker.state).toEqual({ status: "idle" });
  });

  it("release clears the claim, and releasing twice is safe", () => {
    const speaker = new Speaker();
    const pause = vi.fn();
    const release = speaker.claimExternalVoice(pause);

    release();
    release();
    speaker.stop();

    expect(pause).not.toHaveBeenCalled();
  });
});
