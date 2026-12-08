import { createElement, isValidElement, type EffectCallback, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { TUTORIAL_STEPS, type EngineRow } from "@/lib/setup-tutorial";

const fixture = vi.hoisted(() => ({ values: [] as unknown[], index: 0, effects: [] as EffectCallback[] }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const index = fixture.index++;
    if (!(index in fixture.values)) fixture.values[index] = typeof initial === "function" ? initial() : initial;
    return [fixture.values[index], (next: unknown) => {
      fixture.values[index] = typeof next === "function" ? next(fixture.values[index]) : next;
    }];
  },
  useEffect: (effect: EffectCallback) => {
    fixture.effects.push(effect);
  },
  useRef: () => ({ current: null }),
  useCallback: (fn: unknown) => fn,
}));
vi.mock("@/state/store", () => ({ useStore: () => ({}) }));
vi.mock("@/components/EngineSetup", () => ({
  CommandRow: ({ command }: { command: string }) => createElement("code", null, command),
  installCommandFor: () => null,
}));
import { SetupTutorialCard, SetupTutorialModal } from "./SetupTutorial";

type Node = ReactElement<Record<string, unknown> & { onClick?: () => void; children?: ReactNode }>;

function find(node: ReactNode, match: (props: Record<string, unknown>) => boolean): Node[] {
  if (Array.isArray(node)) return node.flatMap((child) => find(child, match));
  if (!isValidElement(node)) return [];
  const element = node as Node;
  return [...(match(element.props) ? [element] : []), ...find(element.props.children, match)];
}

const rows: EngineRow[] = [
  { id: "ollama", name: "Ollama", status: "missing", command: "brew install ollama && ollama serve" },
  { id: "claude", name: "Claude Code", status: "ready", command: null },
  { id: "codex", name: "Codex", status: "signIn", command: "codex login" },
  { id: "kiro", name: "Kiro CLI", status: "missing", command: "curl -fsSL https://cli.kiro.dev/install | bash" },
];

function card(step: (typeof TUTORIAL_STEPS)[number], overrides: Partial<Parameters<typeof SetupTutorialCard>[0]> = {}) {
  const props = {
    platform: "darwin" as const,
    step,
    rows,
    checking: false,
    hasBot: true,
    onStep: vi.fn(),
    onSkip: vi.fn(),
    onRecheck: vi.fn(),
    onCreateBot: vi.fn(),
    onOpenChat: vi.fn(),
    ...overrides,
  };
  return { props, tree: SetupTutorialCard(props) };
}

afterEach(() => {
  fixture.values = [];
  fixture.index = 0;
  fixture.effects = [];
  vi.unstubAllGlobals();
});

describe("SetupTutorialCard", () => {
  setLocale("en");

  it("shows a working Skip tutorial button on every step", () => {
    for (const step of TUTORIAL_STEPS) {
      const { props, tree } = card(step);
      expect(renderToStaticMarkup(tree)).toContain("Skip tutorial");
      const [skip] = find(tree, (p) => "data-skip-tutorial" in p);
      expect(skip, step).toBeDefined();
      skip!.props.onClick!();
      expect(props.onSkip, step).toHaveBeenCalledOnce();
    }
  });

  it("walks forward and back through the five steps", () => {
    const first = card("welcome");
    expect(renderToStaticMarkup(first.tree)).toContain("Step 1 of 5");
    find(first.tree, (p) => p.children === "Next")[0]!.props.onClick!();
    expect(first.props.onStep).toHaveBeenCalledWith("engines");
    expect(find(first.tree, (p) => p.children === "Back")).toHaveLength(0);

    const last = card("start");
    expect(renderToStaticMarkup(last.tree)).toContain("Step 5 of 5");
    find(last.tree, (p) => p.children === "Back")[0]!.props.onClick!();
    expect(last.props.onStep).toHaveBeenCalledWith("profiles");
  });

  it("explains the local-first model on the welcome step", () => {
    const html = renderToStaticMarkup(card("welcome").tree);
    expect(html).toContain("Welcome to ASTER");
    expect(html).toContain("stored on this Mac");
  });

  it("lists the four engines with live status, copyable commands and Re-check", () => {
    const { props, tree } = card("engines");
    const html = renderToStaticMarkup(tree);
    for (const name of ["Ollama", "Claude Code", "Codex", "Kiro CLI"]) expect(html).toContain(name);
    expect(html).toContain("Ready");
    expect(html).toContain("Needs sign-in");
    expect(html).toContain("Not found");
    expect(html).toContain("brew install ollama &amp;&amp; ollama serve");
    expect(html).toContain("curl -fsSL https://cli.kiro.dev/install | bash");
    expect(html).toContain("127.0.0.1:11434");
    expect(html).toContain("You&#x27;re connected");
    // the engines list is a child component; render it to reach its button
    const enginesStep = find(tree, (p) => "rows" in p && "onRecheck" in p)[0]!;
    const inner = (enginesStep.type as (p: unknown) => ReactNode)(enginesStep.props);
    find(inner, (p) => p.children !== undefined && renderToStaticMarkup(createElement("div", null, p.children as ReactNode)).includes("Re-check"))
      .find((el) => el.type === "button")!.props.onClick!();
    expect(props.onRecheck).toHaveBeenCalledOnce();
  });

  it("does not leave a new user stuck when no engine is ready", () => {
    const html = renderToStaticMarkup(card("engines", { rows: rows.map((row) => ({ ...row, status: "missing" as const })) }).tree);
    expect(html).toContain("No engine is ready yet");
    expect(html).toContain("Next");
  });

  it("covers bots, group chats, profiles and Dev Mode", () => {
    const bots = renderToStaticMarkup(card("bots").tree);
    expect(bots).toContain("SOUL.md");
    expect(bots).toContain("MEMORY.md");
    expect(bots).toContain("Auto routing");
    const profiles = renderToStaticMarkup(card("profiles").tree);
    expect(profiles).toContain("Switch account");
    expect(profiles).toContain("4–6 digit PIN");
    expect(profiles).toContain("Option ⌥ + Command ⌘");
  });

  it("speaks Windows on a PC: this PC, PowerShell, Alt + Ctrl", () => {
    const welcome = renderToStaticMarkup(card("welcome", { platform: "win32" }).tree);
    expect(welcome).toContain("stored on this PC");
    expect(welcome).not.toContain("Mac");
    const profiles = renderToStaticMarkup(card("profiles", { platform: "win32" }).tree);
    expect(profiles).toContain("hold Alt + Ctrl and click");
    expect(profiles).not.toContain("⌘");
    const { tree } = card("engines", { platform: "win32" });
    const enginesStep = find(tree, (p) => "rows" in p && "onRecheck" in p)[0]!;
    expect(enginesStep.props.terminal).toBe("PowerShell");
    expect(renderToStaticMarkup(tree)).toContain("Install one in PowerShell");
  });

  it("ends with create bot, open chat and finish", () => {
    const { props, tree } = card("start");
    find(tree, (p) => p.children === "Create my first bot")[0]!.props.onClick!();
    expect(props.onCreateBot).toHaveBeenCalledOnce();
    find(tree, (p) => p.children === "Open default chat")[0]!.props.onClick!();
    expect(props.onOpenChat).toHaveBeenCalledOnce();
    find(tree, (p) => p.children === "Finish")[0]!.props.onClick!();
    expect(props.onSkip).toHaveBeenCalledOnce();
    const noBot = card("start", { hasBot: false }).tree;
    expect(find(noBot, (p) => p.children === "Open default chat")[0]!.props.disabled).toBe(true);
  });
});

describe("SetupTutorialModal", () => {
  it("Escape closes it from anywhere", () => {
    const target = new EventTarget();
    vi.stubGlobal("window", target);
    const onClose = vi.fn();
    SetupTutorialModal({ platform: "darwin", rows, onRecheck: async () => {}, hasBot: true, onClose, onCreateBot: vi.fn(), onOpenChat: vi.fn() });
    const cleanups = fixture.effects.map((effect) => effect());
    target.dispatchEvent(Object.assign(new Event("keydown"), { key: "Enter" }));
    expect(onClose).not.toHaveBeenCalled();
    target.dispatchEvent(Object.assign(new Event("keydown"), { key: "Escape" }));
    expect(onClose).toHaveBeenCalledOnce();
    for (const cleanup of cleanups) if (typeof cleanup === "function") cleanup();
    target.dispatchEvent(Object.assign(new Event("keydown"), { key: "Escape" }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});
