import { afterEach, describe, expect, it, vi } from "vitest";
import { composerDictation, dictationErrorCode, withDictation } from "./composer-dictation";

type Line = { partial?: boolean; text?: string };

function fakeBridge() {
  let onText: ((line: Line) => void) | null = null;
  let onEnd: ((info: { code: number | null; reason?: string }) => void) | null = null;
  const bridge = {
    speechStart: vi.fn(async () => undefined),
    speechStop: vi.fn(async () => undefined),
    speechFinish: vi.fn(async () => undefined),
    onSpeechTranscript: (cb: (line: Line) => void) => { onText = cb; return () => { onText = null; }; },
    onSpeechEnd: (cb: (info: { code: number | null; reason?: string }) => void) => { onEnd = cb; return () => { onEnd = null; }; },
  };
  return { bridge, say: (line: Line) => onText?.(line), end: (code: number, reason?: string) => onEnd?.({ code, reason }) };
}

afterEach(() => {
  composerDictation.cancel();
  composerDictation.dismissError();
  vi.unstubAllGlobals();
});

describe("composer dictation", () => {
  it("types into the box and never sends: start, live text, finish keeps the final words", () => {
    const fake = fakeBridge();
    vi.stubGlobal("window", { ogb: fake.bridge });
    let box = "Hello team,";
    const base = box;
    composerDictation.start({ owner: "draft-1", onText: (spoken) => { box = withDictation(base, spoken); } });
    expect(fake.bridge.speechStart).toHaveBeenCalledWith();
    expect(composerDictation.state).toMatchObject({ status: "listening", owner: "draft-1" });

    fake.say({ partial: true, text: "the build is" });
    expect(box).toBe("Hello team, the build is");
    composerDictation.finish();
    expect(fake.bridge.speechFinish).toHaveBeenCalled();
    expect(composerDictation.state.status).toBe("finishing");
    fake.say({ partial: false, text: "The build is green." });
    fake.end(0, "completed");
    expect(box).toBe("Hello team, The build is green.");
    expect(composerDictation.state).toEqual({ status: "idle" });
  });

  it("reports a refused microphone and ignores another composer's session", () => {
    const fake = fakeBridge();
    vi.stubGlobal("window", { ogb: fake.bridge });
    composerDictation.start({ owner: "a", onText: () => {} });
    composerDictation.cancelIfOwner("b");
    expect(composerDictation.state.status).toBe("listening");
    fake.end(1, "mic-not-authorized");
    expect(composerDictation.state).toMatchObject({ status: "error", error: "permission" });
  });

  it("appends after existing text and maps helper reasons", () => {
    expect(withDictation("", " hi ")).toBe("hi");
    expect(withDictation("Note:", "ship it")).toBe("Note: ship it");
    expect(withDictation("Line\n", "next")).toBe("Line\nnext");
    expect(withDictation("keep", "  ")).toBe("keep");
    expect(dictationErrorCode("speech-not-authorized")).toBe("permission");
    expect(dictationErrorCode("dictation-disabled")).toBe("dictation-disabled");
    expect(dictationErrorCode("model-missing")).toBe("failed");
  });
});
