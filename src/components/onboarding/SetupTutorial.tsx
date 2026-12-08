// The setup tutorial (src/lib/setup-tutorial.ts has the rules): five short
// steps after the welcome flow, with "Skip tutorial" on every step and Escape
// to leave at once. The gate opens it once per profile and on request from
// Settings → General → Replay setup tutorial.
import { useCallback, useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { Check, CircleAlert, CircleDashed, ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { AsterMark } from "@/components/aster/AsterMark";
import { CommandRow, installCommandFor } from "@/components/EngineSetup";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { hostedMember, welcomeDue, type WelcomeViewer } from "@/lib/onboarding";
import { emailGateDone } from "@/lib/analytics";
import { hostPlatform, type HostPlatform } from "@/lib/host-platform";
import {
  anyEngineReady,
  engineRows,
  markTutorialCompleted,
  platformWords,
  nextStep,
  previousStep,
  TUTORIAL_OPEN_EVENT,
  TUTORIAL_STEPS,
  tutorialCompleted,
  tutorialDue,
  tutorialKeyAction,
  type EngineRow,
  type TutorialStep,
} from "@/lib/setup-tutorial";
import { useStore } from "@/state/store";
import { ProgressDots } from "./ProgressDots";
import { QuietButton } from "./beats/shared";

const PRIMARY = "rounded-lg bg-accent px-3.5 py-1.5 text-[13px] font-medium text-white transition-[transform,opacity] duration-150 active:scale-[0.98] disabled:opacity-40";

export function SetupTutorialGate({ viewer }: { viewer: WelcomeViewer | null }) {
  const { state, dispatch, refreshInstances } = useStore();
  // Read once per mount; Skip/Finish flip it locally as well as in storage.
  const [completed, setCompleted] = useState(() => tutorialCompleted());
  const [replay, setReplay] = useState(false);

  useEffect(() => {
    const open = () => setReplay(true);
    window.addEventListener(TUTORIAL_OPEN_EVENT, open);
    return () => window.removeEventListener(TUTORIAL_OPEN_EVENT, open);
  }, []);

  const remoteClient = window.ogb?.remoteClient?.active === true;
  const due = viewer !== null && tutorialDue({
    completed,
    configLoaded: Boolean(state.config),
    welcomePending: welcomeDue(state.config, {
      remoteClient,
      legacyDone: emailGateDone(),
      hosted: viewer.hosted,
      canSave: viewer.canSave,
      cloudHome: viewer.cloudHome,
    }),
    welcomeOpen: state.welcomeOpen,
    tourOpen: state.tourOpen,
    settingsOpen: state.appSettingsOpen,
    remoteClient,
    ownsComputer: !hostedMember(viewer) && !viewer.cloudHome,
  });
  if (!replay && !due) return null;

  const close = () => {
    markTutorialCompleted();
    setCompleted(true);
    setReplay(false);
  };
  const firstBot = state.bots.find((bot) => !bot.hidden) ?? null;

  return (
    <SetupTutorialModal
      platform={hostPlatform()}
      rows={engineRows(state.instances, installCommandFor)}
      onRecheck={refreshInstances}
      hasBot={firstBot !== null}
      onClose={close}
      onCreateBot={() => {
        close();
        dispatch({ type: "toggleNewBot", open: true });
      }}
      onOpenChat={() => {
        close();
        if (firstBot) dispatch({ type: "select", id: firstBot.id });
      }}
    />
  );
}

export function SetupTutorialModal({
  platform,
  rows,
  onRecheck,
  hasBot,
  onClose,
  onCreateBot,
  onOpenChat,
  initialStep = "welcome",
}: {
  platform: HostPlatform;
  rows: EngineRow[];
  onRecheck: () => Promise<void>;
  hasBot: boolean;
  onClose: () => void;
  onCreateBot: () => void;
  onOpenChat: () => void;
  initialStep?: TutorialStep;
}) {
  const [step, setStep] = useState<TutorialStep>(initialStep);
  const [checking, setChecking] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);

  // Escape skips from anywhere, even when focus has left the card.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (tutorialKeyAction(event.key) !== "skip") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [onClose]);

  // Focus the step's primary control, never "Skip tutorial".
  useEffect(() => {
    cardRef.current?.querySelector<HTMLElement>("[data-primary]")?.focus({ preventScroll: true });
  }, [step]);

  const recheck = useCallback(async () => {
    setChecking(true);
    try {
      await onRecheck();
    } catch {
      // the rows keep their last answer; Re-check can be pressed again
    } finally {
      setChecking(false);
    }
  }, [onRecheck]);

  return (
    <SetupTutorialCard
      cardRef={cardRef}
      platform={platform}
      step={step}
      rows={rows}
      checking={checking}
      hasBot={hasBot}
      onStep={setStep}
      onSkip={onClose}
      onRecheck={() => void recheck()}
      onCreateBot={onCreateBot}
      onOpenChat={onOpenChat}
    />
  );
}

/** The card itself, free of hooks so each step renders in tests. */
export function SetupTutorialCard({
  cardRef,
  platform,
  step,
  rows,
  checking,
  hasBot,
  onStep,
  onSkip,
  onRecheck,
  onCreateBot,
  onOpenChat,
}: {
  cardRef?: Ref<HTMLDivElement>;
  platform: HostPlatform;
  step: TutorialStep;
  rows: EngineRow[];
  checking: boolean;
  hasBot: boolean;
  onStep: (step: TutorialStep) => void;
  onSkip: () => void;
  onRecheck: () => void;
  onCreateBot: () => void;
  onOpenChat: () => void;
}) {
  const index = TUTORIAL_STEPS.indexOf(step);
  const back = previousStep(step);
  const next = nextStep(step);
  const words = platformWords(platform);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-3 backdrop-blur-[2px] sm:p-8">
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-label={t("setupTutorial.dialog")}
        data-setup-tutorial={step}
        className="relative flex max-h-full w-full max-w-[560px] flex-col overflow-hidden rounded-2xl border border-hairline/40 bg-panel p-5 shadow-[0_30px_80px_-28px_rgba(0,0,0,0.45),0_8px_24px_-12px_rgba(0,0,0,0.25)] outline-none sm:p-7"
      >
        <header className="flex shrink-0 items-center gap-3">
          <AsterMark size={36} label="ASTER" />
          <h1 className="min-w-0 flex-1 text-[18px] font-semibold text-ink">{t(`setupTutorial.${step}.title`)}</h1>
          <button
            type="button"
            onClick={onSkip}
            data-skip-tutorial
            className="shrink-0 rounded-lg border border-hairline/60 px-2.5 py-1 text-[12px] font-medium text-ink-secondary transition-colors hover:bg-control hover:text-ink"
          >
            {t("setupTutorial.skip")}
          </button>
        </header>

        <div key={step} className="-mx-1 mt-4 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-1 text-[13.5px] leading-relaxed text-ink-secondary">
          {step === "welcome" && (
            <>
              <p>{t("setupTutorial.welcome.line1", words)}</p>
              <p>{t("setupTutorial.welcome.line2", words)}</p>
            </>
          )}
          {step === "engines" && <EnginesStep rows={rows} checking={checking} onRecheck={onRecheck} terminal={words.terminal} />}
          {step === "bots" && (
            <>
              <Point>{t("setupTutorial.bots.bot")}</Point>
              <Point>{t("setupTutorial.bots.room")}</Point>
            </>
          )}
          {step === "profiles" && (
            <>
              <Point>{t("setupTutorial.profiles.switcher")}</Point>
              <Point>{t("setupTutorial.profiles.devMode", words)}</Point>
            </>
          )}
          {step === "start" && (
            <>
              <p>{t("setupTutorial.start.intro")}</p>
              <div className="flex flex-wrap gap-2 pt-1">
                <button type="button" data-primary onClick={onCreateBot} className={PRIMARY}>
                  {t("setupTutorial.start.createBot")}
                </button>
                <button type="button" onClick={onOpenChat} disabled={!hasBot} className="ui-button">
                  {t("setupTutorial.start.openChat")}
                </button>
                <button type="button" onClick={onSkip} className="ui-button">
                  {t("setupTutorial.start.finish")}
                </button>
              </div>
            </>
          )}
        </div>

        <footer className="mt-5 flex shrink-0 items-center justify-between gap-3">
          {back ? <QuietButton onClick={() => onStep(back)}>{t("setupTutorial.back")}</QuietButton> : <span />}
          <div className="flex items-center gap-3">
            <ProgressDots items={TUTORIAL_STEPS.map((id) => ({ id }))} index={index} />
            <span className="text-[11px] text-ink-secondary" aria-live="polite">
              {t("setupTutorial.progress", { current: index + 1, total: TUTORIAL_STEPS.length })}
            </span>
          </div>
          {next ? (
            <button type="button" data-primary={step === "start" ? undefined : true} onClick={() => onStep(next)} className={PRIMARY}>
              {t("setupTutorial.next")}
            </button>
          ) : (
            <span />
          )}
        </footer>
      </div>
    </div>
  );
}

function Point({ children }: { children: ReactNode }) {
  return (
    <p className="flex gap-2">
      <span aria-hidden="true" className="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
      <span>{children}</span>
    </p>
  );
}

const STATUS_ICON = { ready: Check, signIn: CircleAlert, missing: CircleDashed } as const;
const STATUS_TONE = { ready: "text-success", signIn: "text-warning", missing: "text-ink-secondary" } as const;

function EnginesStep({ rows, checking, onRecheck, terminal }: { rows: EngineRow[]; checking: boolean; onRecheck: () => void; terminal: string }) {
  const ready = anyEngineReady(rows);
  return (
    <>
      <p>{t("setupTutorial.engines.intro", { terminal })}</p>
      <ul className="flex flex-col gap-2" aria-busy={checking}>
        {rows.map((row) => {
          const Icon = STATUS_ICON[row.status];
          return (
            <li key={row.id} data-engine={row.id} data-status={row.status} className="rounded-xl border border-hairline/50 bg-app/60 px-3 py-2">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 font-medium text-ink">{row.name}</span>
                <span className={cn("flex items-center gap-1 text-[12px]", STATUS_TONE[row.status])}>
                  <Icon size={13} aria-hidden="true" />
                  {t(`setupTutorial.engines.${row.status}`)}
                </span>
              </div>
              {row.command && <CommandRow command={row.command} actionLabel={t(row.status === "signIn" ? "engineSetup.openSignIn" : "engineSetup.openInstall")} compact />}
              {row.status === "missing" && !row.command && row.docsUrl && (
                <a href={row.docsUrl} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-[12px] text-accent hover:underline">
                  {t("setupTutorial.engines.docs")} <ExternalLink size={11} aria-hidden="true" />
                </a>
              )}
              {row.id === "ollama" && row.status === "missing" && (
                <p className="mt-1 text-[11.5px]">{t("setupTutorial.engines.ollamaHint")}</p>
              )}
            </li>
          );
        })}
      </ul>
      <div className="flex items-center justify-between gap-3">
        <p className="text-[12px]" role="status">
          {t(ready ? "setupTutorial.engines.someReady" : "setupTutorial.engines.noneYet")}
        </p>
        <button type="button" onClick={onRecheck} disabled={checking} className="ui-button shrink-0">
          {checking ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={13} aria-hidden="true" />}
          {t(checking ? "setupTutorial.engines.checking" : "setupTutorial.engines.recheck")}
        </button>
      </div>
    </>
  );
}
