// Settings → Profiles. Several people (or contexts) on one Mac, each with
// their own bots, chats, memories and workspaces. Every operation runs in
// the desktop (electron/profiles.mjs); switching replaces this window with
// one in the next profile's own session, served by that profile's server.
import { useCallback, useEffect, useState } from "react";
import { Loader2, Lock } from "lucide-react";

import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import {
  orderedProfiles,
  pinInput,
  pinProblem,
  profileErrorMessage,
  profileInitial,
  profilesBridge,
  switchProfile,
} from "@/lib/profiles";
import { Card } from "./SettingsPrimitives";
import { ProfileEmailSignIn } from "./ProfileEmailSignIn";

const INPUT = "w-full rounded-lg border border-hairline/40 bg-inset px-3 py-2 text-[13px] text-ink placeholder:text-ink-secondary focus:outline-none";
const BUTTON = "shrink-0 cursor-pointer rounded-lg bg-control px-3 py-2 text-[13px] font-medium text-ink hover:bg-raised-hover disabled:cursor-not-allowed disabled:opacity-50";

export function ProfilesSettings() {
  const bridge = profilesBridge();
  const [state, setState] = useState<DesktopProfilesState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Which locked profile is asking for its passcode, and for what.
  const [prompt, setPrompt] = useState<{ id: string; action: "switch" | "delete" } | null>(null);
  const [passcode, setPasscode] = useState("");
  const [newName, setNewName] = useState("");
  const [newPasscode, setNewPasscode] = useState("");
  const [ownPasscode, setOwnPasscode] = useState("");
  const [currentPasscode, setCurrentPasscode] = useState("");
  const [claudeToken, setClaudeToken] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!bridge) return;
    try {
      setState(await bridge.list());
    } catch (cause) {
      setError(profileErrorMessage(cause));
    }
  }, [bridge]);

  useEffect(() => { void refresh(); }, [refresh]);

  if (!bridge || !state) return null;
  if (!state.enabled) {
    return (
      <Card title={t("profiles.title")} subtitle={t("profiles.pinned")}>
        <span />
      </Card>
    );
  }

  const run = async (key: string, work: () => Promise<DesktopProfilesState | void>) => {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      const next = await work();
      if (next) setState(next);
      return true;
    } catch (cause) {
      setError(profileErrorMessage(cause));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const profiles = orderedProfiles(state);
  const active = profiles.find(profile => profile.active) ?? null;

  const startSwitch = (profile: DesktopProfile) => {
    if (profile.locked) {
      setPrompt({ id: profile.id, action: "switch" });
      setPasscode("");
      return;
    }
    // On success this window closes and the profile's own window opens.
    void run(`switch:${profile.id}`, () => switchProfile(bridge, profile));
  };

  const remove = async (profile: DesktopProfile, code?: string) => {
    if (profile.locked && !code) {
      setPrompt({ id: profile.id, action: "delete" });
      setPasscode("");
      return;
    }
    const confirmed = await (window.ogb?.confirm(t("profiles.deleteConfirm", { name: profile.name })) ?? Promise.resolve(false));
    if (!confirmed) return;
    if (await run(`delete:${profile.id}`, () => bridge.delete(profile.id, code))) setPrompt(null);
  };

  const submitPrompt = async () => {
    if (!prompt) return;
    const profile = profiles.find(entry => entry.id === prompt.id);
    if (!profile) return;
    if (prompt.action === "delete") return remove(profile, passcode);
    if (await run(`switch:${profile.id}`, () => switchProfile(bridge, profile, passcode))) setPrompt(null);
    setPasscode("");
  };

  const newPasscodeProblem = pinProblem(newPasscode);
  const ownPasscodeProblem = pinProblem(ownPasscode);

  return (
    <>
      <Card title={t("profiles.title")} subtitle={t("profiles.subtitle")}>
        <div className="flex flex-col gap-2">
          {!state.switchable && <p className="text-[12.5px] text-ink-secondary">{t("profiles.devOnly")}</p>}
          <ul className="flex flex-col gap-1.5" aria-label={t("profiles.title")}>
            {profiles.map(profile => (
              <li key={profile.id} className="flex flex-col gap-2 rounded-lg border border-hairline/40 px-3 py-2">
                <div className="flex items-center gap-3">
                  <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full bg-control text-[13px] font-semibold text-ink">
                    {profileInitial(profile.name)}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[13px] text-ink">
                    {profile.name}
                    {profile.active && <span className="ml-2 text-[12px] text-success">{t("profiles.open")}</span>}
                  </span>
                  {profile.locked && <Lock size={13} className="shrink-0 text-ink-secondary" aria-label={t("profiles.locked")} />}
                  {!profile.active && (
                    <>
                      <button type="button" className={BUTTON} disabled={busy !== null || !state.switchable} onClick={() => startSwitch(profile)}>
                        {busy === `switch:${profile.id}` ? <Loader2 size={13} className="animate-spin" /> : t("profiles.switch")}
                      </button>
                      <button type="button" className={cn(BUTTON, "text-danger")} disabled={busy !== null} onClick={() => void remove(profile)}>
                        {t("profiles.delete")}
                      </button>
                    </>
                  )}
                </div>
                {prompt?.id === profile.id && (
                  <form
                    className="flex gap-2"
                    onSubmit={(event) => { event.preventDefault(); void submitPrompt(); }}
                  >
                    <input
                      type="password"
                      autoFocus
                      autoComplete="off"
                      value={passcode}
                      inputMode="numeric" maxLength={6} onChange={(event) => setPasscode(pinInput(event.target.value))}
                      placeholder={t("profiles.passcodeFor", { name: profile.name })}
                      aria-label={t("profiles.passcodeFor", { name: profile.name })}
                      className={INPUT}
                    />
                    <button type="submit" className={BUTTON} disabled={busy !== null || !passcode}>
                      {prompt.action === "delete" ? t("profiles.delete") : t("profiles.unlock")}
                    </button>
                    <button type="button" className={BUTTON} onClick={() => setPrompt(null)}>{t("profiles.cancel")}</button>
                  </form>
                )}
              </li>
            ))}
          </ul>
          {error && <p role="alert" className="text-[12.5px] text-danger">{error}</p>}
          {notice && <p role="status" className="text-[12.5px] text-success">{notice}</p>}
        </div>
      </Card>

      {state.emailSignIn && state.switchable && (
        <Card title={t("profiles.email.title")} subtitle={t("profiles.email.subtitle")}>
          <ProfileEmailSignIn bridge={bridge} provider={state.emailMode} activeProfileId={state.activeProfileId} />
        </Card>
      )}

      {state.emailMode === "supabase" && active && (
        <Card
          title={t("profiles.account.syncTitle")}
          subtitle={active.synced && active.email ? t("profiles.account.syncOn", { email: active.email }) : t("profiles.account.syncOff")}
        >
          {active.synced ? (
            <div className="flex justify-end">
              <button type="button" className={BUTTON} disabled={busy !== null} onClick={() => void run("signout", () => bridge.accountSignOut())}>
                {t("profiles.account.signOut")}
              </button>
            </div>
          ) : (
            <ProfileEmailSignIn
              bridge={bridge}
              mode="link"
              provider="supabase"
              activeProfileId={state.activeProfileId}
              onLinked={(next) => { setState(next); setNotice(t("profiles.email.linkDone")); }}
            />
          )}
        </Card>
      )}

      {state.emailMode === "code" && active && (
        <Card
          title={t("profiles.email.linkTitle", { name: active.name })}
          subtitle={active.email ? t("profiles.email.linked", { email: active.email }) : t("profiles.email.linkSubtitle")}
        >
          <ProfileEmailSignIn
            bridge={bridge}
            mode="link"
            activeProfileId={state.activeProfileId}
            onLinked={(next) => { setState(next); setNotice(t("profiles.email.linkDone")); }}
          />
        </Card>
      )}

      <Card title={t("profiles.create.title")} subtitle={t("profiles.create.subtitle")}>
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void run("create", () => bridge.create({ name: newName, ...(newPasscode ? { passcode: newPasscode } : {}) })).then((ok) => {
              if (!ok) return;
              setNewName("");
              setNewPasscode("");
              setNotice(t("profiles.create.done"));
            });
          }}
        >
          <input value={newName} onChange={(event) => setNewName(event.target.value)} maxLength={60} placeholder={t("profiles.create.name")} aria-label={t("profiles.create.name")} className={INPUT} />
          <input type="password" autoComplete="new-password" value={newPasscode} inputMode="numeric" maxLength={6} onChange={(event) => setNewPasscode(pinInput(event.target.value))} placeholder={t("profiles.create.passcode")} aria-label={t("profiles.create.passcode")} className={INPUT} />
          {newPasscodeProblem && <p className="text-[12px] text-danger">{t("profiles.passcodeRule")}</p>}
          <div className="flex justify-end">
            <button type="submit" className={BUTTON} disabled={busy !== null || !newName.trim() || newPasscodeProblem !== null}>{t("profiles.create.button")}</button>
          </div>
        </form>
      </Card>

      {active && (
        <Card title={t("profiles.lock.title", { name: active.name })} subtitle={t("profiles.lock.subtitle")}>
          <form
            className="flex flex-col gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void run("lock", () => bridge.update(active.id, { passcode: ownPasscode, ...(active.locked ? { currentPasscode } : {}) })).then((ok) => {
                if (!ok) return;
                setOwnPasscode("");
                setCurrentPasscode("");
                setNotice(ownPasscode ? t("profiles.lock.set") : t("profiles.lock.cleared"));
              });
            }}
          >
            {active.locked && (
              <input type="password" autoComplete="current-password" value={currentPasscode} inputMode="numeric" maxLength={6} onChange={(event) => setCurrentPasscode(pinInput(event.target.value))} placeholder={t("profiles.lock.current")} aria-label={t("profiles.lock.current")} className={INPUT} />
            )}
            <input type="password" autoComplete="new-password" value={ownPasscode} inputMode="numeric" maxLength={6} onChange={(event) => setOwnPasscode(pinInput(event.target.value))} placeholder={active.locked ? t("profiles.lock.newOrEmpty") : t("profiles.lock.new")} aria-label={t("profiles.lock.new")} className={INPUT} />
            {ownPasscodeProblem && <p className="text-[12px] text-danger">{t("profiles.passcodeRule")}</p>}
            <div className="flex justify-end">
              <button type="submit" className={BUTTON} disabled={busy !== null || ownPasscodeProblem !== null || (!active.locked && !ownPasscode) || (active.locked && !currentPasscode)}>
                {t("profiles.lock.save")}
              </button>
            </div>
          </form>
        </Card>
      )}

      <Card title={t("profiles.claude.title")} subtitle={t("profiles.claude.subtitle")}>
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void run("claude", async () => { await bridge.setSharedClaudeToken(claudeToken); }).then((ok) => {
              if (!ok) return;
              setNotice(claudeToken.trim() ? t("profiles.claude.saved") : t("profiles.claude.cleared"));
              setClaudeToken("");
            });
          }}
        >
          <input type="password" autoComplete="off" value={claudeToken} onChange={(event) => setClaudeToken(event.target.value)} placeholder={t("profiles.claude.placeholder")} aria-label={t("profiles.claude.placeholder")} className={INPUT} />
          <button type="submit" className={BUTTON} disabled={busy !== null || !state.switchable}>
            {busy === "claude" ? <Loader2 size={13} className="animate-spin" /> : t("profiles.claude.save")}
          </button>
        </form>
      </Card>
    </>
  );
}
