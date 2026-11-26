// Settings → General → Dictation (desktop only). Chooses the engine behind
// the composer microphone, calls and push-to-talk: Apple Speech, or NVIDIA
// Parakeet running on this Mac's Neural Engine once its model is downloaded,
// plus the deterministic transcript clean-up. State lives in the main process
// (electron/dictation.mjs); this card only reflects and edits it.
import { useEffect, useState } from "react";
import { Download, Loader2 } from "lucide-react";

import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { Card, Switch } from "./SettingsPrimitives";

const ENGINE_LABEL = { apple: "dictation.engine.apple", parakeet: "dictation.engine.parakeet" } as const;
const ENGINE_DETAIL = { apple: "dictation.engine.apple.detail", parakeet: "dictation.engine.parakeet.detail" } as const;
const BUTTON = "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg bg-control px-3 py-2 text-[13px] font-medium text-ink hover:bg-raised-hover disabled:cursor-not-allowed disabled:opacity-50";

export function dictationUnsupportedText(reason: DictationStatus["parakeet"]["reason"]): string {
  switch (reason) {
    case "needs-apple-silicon": return t("dictation.parakeet.needsAppleSilicon");
    case "needs-macos-14": return t("dictation.parakeet.needsMacos14");
    case "helper-missing": return t("dictation.parakeet.helperMissing");
    default: return t("dictation.parakeet.unsupported");
  }
}

export function DictationSettings() {
  const bridge = typeof window === "undefined" ? undefined : window.ogb?.dictation;
  const [status, setStatus] = useState<DictationStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!bridge) return;
    let live = true;
    void bridge.status().then((next) => { if (live) setStatus(next); }).catch(() => undefined);
    const off = bridge.onStatus((next) => setStatus(next));
    return () => { live = false; off(); };
  }, [bridge]);

  if (!bridge || !status) return null;

  const act = async (work: () => Promise<DictationStatus>) => {
    setError(null);
    try {
      setStatus(await work());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  const parakeet = status.parakeet;
  const waitingForModel = status.engine === "parakeet" && !parakeet.installed;
  const percent = Math.round((parakeet.progress ?? 0) * 100);

  return (
    <Card title={t("dictation.title")} subtitle={t("dictation.subtitle")}>
      <div className="flex flex-col gap-4">
        <div role="radiogroup" aria-label={t("dictation.engine")} className="flex flex-col gap-2">
          {(["apple", "parakeet"] as const).map((engine) => {
            const disabled = engine === "parakeet" && !parakeet.supported;
            return (
              <label
                key={engine}
                className={cn(
                  "flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5",
                  status.engine === engine ? "border-accent-border bg-control" : "border-hairline/40",
                  disabled && "cursor-not-allowed opacity-60",
                )}
              >
                <input
                  type="radio"
                  name="dictation-engine"
                  className="mt-1 accent-[var(--color-accent)]"
                  checked={status.engine === engine}
                  disabled={disabled}
                  onChange={() => void act(() => bridge.update({ engine }))}
                />
                <span className="min-w-0">
                  <span className="block text-[14px] font-medium text-ink">{t(ENGINE_LABEL[engine])}</span>
                  <span className="block text-[12px] leading-relaxed text-ink-secondary">
                    {disabled ? dictationUnsupportedText(parakeet.reason) : t(ENGINE_DETAIL[engine])}
                  </span>
                </span>
              </label>
            );
          })}
        </div>

        {parakeet.supported && !parakeet.installed && (
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className={BUTTON} disabled={parakeet.downloading} onClick={() => void act(() => bridge.downloadModel())}>
              {parakeet.downloading ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
              {parakeet.downloading ? t("dictation.model.downloading", { percent }) : t("dictation.model.download")}
            </button>
            <span className="text-[12px] text-ink-secondary">
              {waitingForModel ? t("dictation.model.usingAppleUntilReady") : t("dictation.model.size")}
            </span>
            {parakeet.downloading && (
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-inset" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
                <div className="h-full bg-accent transition-[width]" style={{ width: `${percent}%` }} />
              </div>
            )}
          </div>
        )}
        {parakeet.installed && (
          <div role="status" className="flex items-center gap-2 text-[13px] text-success">
            <span className="size-1.5 rounded-full bg-success" />
            {status.active === "parakeet" ? t("dictation.model.active") : t("dictation.model.installed")}
          </div>
        )}
        {(parakeet.error || error) && (
          <div className="text-[12px] text-danger" role="alert">{error ?? t("dictation.model.failed")}</div>
        )}

        <div className="flex items-start justify-between gap-4 border-t border-hairline/40 pt-4">
          <div className="min-w-0">
            <div className="text-[14px] font-medium text-ink">{t("dictation.cleanup")}</div>
            <div className="mt-1 text-[12px] leading-relaxed text-ink-secondary">{t("dictation.cleanup.detail")}</div>
          </div>
          <Switch
            checked={status.cleanup}
            aria-label={t("dictation.cleanup")}
            onClick={() => void act(() => bridge.update({ cleanup: !status.cleanup }))}
          />
        </div>
      </div>
    </Card>
  );
}
