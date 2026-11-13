// Settings → Engines → Ollama: where the local Ollama server is, and whether
// it answers. Models run directly against it (server/drivers/ollama.ts); no
// Claude, Codex or cloud sign-in is involved.
import { useEffect, useState } from "react";
import { Check, Loader2, RefreshCw } from "lucide-react";

import { api, useStore, type InstanceInfo } from "@/state/store";
import { t } from "@/lib/i18n";

const DEFAULT_URL = "http://127.0.0.1:11434";
const INPUT = "w-full rounded-lg border border-hairline/40 bg-inset px-3 py-2 font-mono text-[12.5px] text-ink placeholder:text-ink-secondary focus:outline-none";
const BUTTON = "flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg bg-control px-3 py-2 text-[13px] font-medium text-ink hover:bg-raised-hover disabled:cursor-not-allowed disabled:opacity-50";

/** One line about the server: models found, empty, or not reachable. */
export function ollamaStatus(instance: Pick<InstanceInfo, "snapshot" | "models">): { ok: boolean; text: string } {
  if (instance.snapshot.state !== "available") {
    return { ok: false, text: instance.snapshot.reason || t("ollama.notRunning") };
  }
  const count = instance.models.options.length;
  return count ? { ok: true, text: t("ollama.models", { count }) } : { ok: true, text: t("ollama.noModels") };
}

export function OllamaSettings({ instance }: { instance: InstanceInfo }) {
  const { refreshInstances } = useStore();
  const saved = instance.endpoint ?? DEFAULT_URL;
  const [url, setUrl] = useState(saved);
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => setUrl(saved), [saved]);

  const run = async (kind: "save" | "test", work: () => Promise<unknown>) => {
    setBusy(kind);
    setError(null);
    try {
      await work();
      await refreshInstances();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  const id = encodeURIComponent(instance.instanceId);
  const save = () => run("save", () => api(`/api/instances/${id}`, { method: "PATCH", body: JSON.stringify({ url: url.trim() || DEFAULT_URL }) }));
  const test = () => run("test", () => api(`/api/instances/${id}/refresh-models`, { method: "POST", body: JSON.stringify({}) }));
  const status = ollamaStatus(instance);

  return (
    <div className="mt-3 flex flex-col gap-2">
      <label className="flex flex-col gap-1.5">
        <span className="text-[12px] font-medium text-ink-secondary">{t("ollama.address")}</span>
        <div className="flex gap-2">
          <input value={url} onChange={(event) => setUrl(event.target.value)} placeholder={DEFAULT_URL} aria-label={t("ollama.address")} className={INPUT} spellCheck={false} />
          <button type="button" className={BUTTON} disabled={busy !== null || (url.trim() || DEFAULT_URL) === saved} onClick={() => void save()}>
            {busy === "save" ? <Loader2 size={13} className="animate-spin" /> : t("ollama.save")}
          </button>
          <button type="button" className={BUTTON} disabled={busy !== null} onClick={() => void test()}>
            {busy === "test" ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
            {t("ollama.test")}
          </button>
        </div>
      </label>
      <p role="status" data-testid="ollama-status" className={status.ok ? "flex items-center gap-1.5 text-[12px] text-success" : "text-[12px] text-ink-secondary"}>
        {status.ok && <Check size={13} />}
        {status.text}
      </p>
      {error && <p role="alert" className="text-[12px] text-danger">{error}</p>}
    </div>
  );
}
