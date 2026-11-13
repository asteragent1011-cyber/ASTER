// Settings → Connections → Retell calls. With a key and an agent id saved, the
// chat header phone button places a Retell web call instead of local voice
// mode. The key is write-only (GET /api/config reports keySet, never the
// value); the agent id is a setting and comes back as typed.
import { useEffect, useState } from "react";
import { ExternalLink, Loader2 } from "lucide-react";

import { api, useStore, type ConfigStatus } from "@/state/store";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { Card } from "./SettingsPrimitives";

const AGENT_ID = /^agent_[A-Za-z0-9]+$/;
const INPUT = "w-full rounded-lg border border-hairline/40 bg-inset px-3 py-2 text-[13px] text-ink placeholder:text-ink-secondary focus:outline-none";
const BUTTON = "shrink-0 cursor-pointer rounded-lg bg-control px-3 py-2 text-[13px] font-medium text-ink hover:bg-raised-hover disabled:cursor-not-allowed disabled:opacity-50";

export function RetellCallSettings() {
  const { state, dispatch } = useStore();
  const retell = state.config?.retell;
  const [key, setKey] = useState("");
  const [agentId, setAgentId] = useState(retell?.agentId ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { setAgentId(retell?.agentId ?? ""); }, [retell?.agentId]);

  if (!state.config) return null;

  const save = async (patch: { apiKey?: string; agentId?: string; answerWith?: "aster" | "retell" }) => {
    setSaving(true);
    setError(null);
    try {
      const status = await api<ConfigStatus>("/api/config", { method: "PUT", body: JSON.stringify({ retell: patch }) });
      dispatch({ type: "configStatus", config: status });
      if (patch.apiKey !== undefined) setKey("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  const trimmedAgent = agentId.trim();
  const agentInvalid = trimmedAgent !== "" && !AGENT_ID.test(trimmedAgent);
  const agentDirty = trimmedAgent !== (retell?.agentId ?? "");
  const configured = retell?.configured === true;

  return (
    <Card title={t("retell.title")} subtitle={t("retell.subtitle")}>
      <div className="flex flex-col gap-3">
        <div role="status" className="flex items-center gap-2 text-[13px] text-ink-secondary">
          <span className={cn("size-1.5 rounded-full", configured ? "bg-success" : "bg-raised-hover")} />
          <span data-testid="retell-status" className={configured ? "text-success" : undefined}>
            {configured ? t("retell.ready") : !retell?.keySet ? t("retell.needsKey") : t("retell.needsAgent")}
          </span>
        </div>

        <label className="flex flex-col gap-1.5">
          <span className="text-[12px] font-medium text-ink-secondary">{t("retell.key.label")}</span>
          <div className="flex gap-2">
            <input
              type="password"
              value={key}
              onChange={(event) => { setError(null); setKey(event.target.value); }}
              onKeyDown={(event) => event.key === "Enter" && key.trim() && void save({ apiKey: key.trim() })}
              disabled={saving}
              placeholder={retell?.keySet ? t("keys.replace") : "key_…"}
              autoComplete="off"
              spellCheck={false}
              data-testid="retell-key"
              className={INPUT}
            />
            <button type="button" disabled={saving || !key.trim()} onClick={() => void save({ apiKey: key.trim() })} className={BUTTON}>
              {saving ? <Loader2 size={14} className="animate-spin" /> : t("retell.save")}
            </button>
            {retell?.keySet && (
              <button type="button" disabled={saving} onClick={() => void save({ apiKey: "" })} className={BUTTON}>
                {t("retell.remove")}
              </button>
            )}
          </div>
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-[12px] font-medium text-ink-secondary">{t("retell.agent.label")}</span>
          <div className="flex gap-2">
            <input
              type="text"
              value={agentId}
              onChange={(event) => { setError(null); setAgentId(event.target.value); }}
              onKeyDown={(event) => event.key === "Enter" && agentDirty && !agentInvalid && void save({ agentId: trimmedAgent })}
              disabled={saving}
              placeholder="agent_…"
              autoComplete="off"
              spellCheck={false}
              data-testid="retell-agent"
              className={INPUT}
            />
            <button type="button" disabled={saving || !agentDirty || agentInvalid} onClick={() => void save({ agentId: trimmedAgent })} className={BUTTON}>
              {t("retell.save")}
            </button>
          </div>
          {agentInvalid && <span className="text-[12px] text-danger">{t("retell.agent.invalid")}</span>}
        </label>

        <fieldset className="flex flex-col gap-1.5" disabled={saving}>
          <legend className="mb-1 text-[12px] font-medium text-ink-secondary">{t("retell.answer.label")}</legend>
          {(["aster", "retell"] as const).map((mode) => (
            <label key={mode} className="flex cursor-pointer items-start gap-2 text-[13px] text-ink">
              <input
                type="radio"
                name="retell-answer"
                checked={(retell?.answerWith ?? "aster") === mode}
                onChange={() => void save({ answerWith: mode })}
                data-testid={`retell-answer-${mode}`}
                className="mt-0.5"
              />
              <span>
                {mode === "aster" ? t("retell.answer.aster") : t("retell.answer.retell")}
                <span className="block text-[12px] text-ink-secondary">
                  {mode === "aster" ? t("retell.answer.asterHint") : t("retell.answer.retellHint")}
                </span>
              </span>
            </label>
          ))}
        </fieldset>

        {error && <div role="alert" className="text-[12px] text-danger">{error}</div>}

        <a href="https://dashboard.retellai.com" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[12px] text-ink-secondary hover:text-ink">
          {t("retell.link")} <ExternalLink size={12} />
        </a>
      </div>
    </Card>
  );
}
