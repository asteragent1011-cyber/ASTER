// "Switch account" from the sidebar's account menu: the profiles on this Mac,
// a PIN pad for a locked one, and "New profile" with an optional PIN.
//
// Picking a profile asks the desktop to switch (electron/profile-switch.mjs):
// it stops this profile's server, starts the chosen one's, and replaces this
// window with one in that profile's own session. Nothing here resets the
// store by hand; the new window starts from nothing and hydrates from the new
// server, so no chat, draft or cache of this profile carries over.
import { useEffect, useRef, useState } from "react";
import { Loader2, Lock, Mail, Plus, X } from "lucide-react";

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
import { ProfileEmailSignIn } from "./ProfileEmailSignIn";

const INPUT = "w-full rounded-lg border border-hairline/40 bg-inset px-3 py-2 text-[13px] text-ink placeholder:text-ink-secondary focus:outline-none";
const BUTTON = "shrink-0 cursor-pointer rounded-lg bg-control px-3 py-2 text-[13px] font-medium text-ink hover:bg-raised-hover disabled:cursor-not-allowed disabled:opacity-50";

type View = { kind: "list" } | { kind: "pin"; profile: DesktopProfile } | { kind: "new" } | { kind: "email" };

export function ProfileSwitcherDialog({
  open,
  onClose,
  state,
  onChanged,
}: {
  open: boolean;
  onClose: () => void;
  state: DesktopProfilesState | null;
  onChanged: () => void;
}) {
  const [view, setView] = useState<View>({ kind: "list" });
  const [pin, setPin] = useState("");
  const [name, setName] = useState("");
  const [newPin, setNewPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const firstRef = useRef<HTMLButtonElement>(null);
  // Escape must not close the dialog mid-switch; read at keypress time.
  const busyRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setView({ kind: "list" });
    setPin("");
    setName("");
    setNewPin("");
    setError(null);
    firstRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busyRef.current) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const bridge = profilesBridge();
  if (!open || !bridge || !state) return null;

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    busyRef.current = true;
    setError(null);
    try {
      await work();
      return true;
    } catch (cause) {
      setError(profileErrorMessage(cause));
      return false;
    } finally {
      setBusy(false);
      busyRef.current = false;
    }
  };

  // On success the desktop closes this window; nothing else to do here.
  const enter = (profile: DesktopProfile, code?: string) => run(() => switchProfile(bridge, profile, code));

  const choose = (profile: DesktopProfile) => {
    if (profile.active) return onClose();
    setError(null);
    if (profile.locked) {
      setPin("");
      setView({ kind: "pin", profile });
      return;
    }
    void enter(profile);
  };

  const create = () => run(async () => {
    const created = await bridge.create({ name, ...(newPin ? { passcode: newPin } : {}) });
    onChanged();
    const profile = created.profiles.find(entry => entry.id === created.createdProfileId);
    // Straight into the new profile: its PIN was just typed, so no second ask.
    if (profile && created.switchable) await switchProfile(bridge, profile, newPin || undefined);
  });

  const pinRule = pinProblem(view.kind === "new" ? newPin : pin);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
      onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="profile-switcher-title"
        className="glass-dialog relative flex w-full max-w-[380px] flex-col gap-3 rounded-2xl p-5"
      >
        <div className="flex items-center justify-between">
          <h2 id="profile-switcher-title" className="text-[15px] font-semibold text-ink">
            {view.kind === "pin" ? t("profiles.switcher.pinTitle", { name: view.profile.name })
              : view.kind === "new" ? t("profiles.create.title")
              : view.kind === "email" ? t("profiles.email.title") : t("profiles.switcher.title")}
          </h2>
          <button type="button" aria-label={t("profiles.cancel")} className="rounded-md p-1 text-ink-secondary hover:bg-control" onClick={onClose} disabled={busy}>
            <X size={16} />
          </button>
        </div>

        {!state.switchable && <p className="text-[12.5px] text-ink-secondary">{t("profiles.devOnly")}</p>}

        {view.kind === "list" && (
          <>
            <ul className="flex flex-col gap-1.5" aria-label={t("profiles.title")}>
              {orderedProfiles(state).map((profile, index) => (
                <li key={profile.id}>
                  <button
                    ref={index === 0 ? firstRef : undefined}
                    type="button"
                    disabled={busy || (!profile.active && !state.switchable)}
                    onClick={() => choose(profile)}
                    className={cn(
                      "flex w-full items-center gap-3 rounded-xl border border-hairline/40 px-3 py-2 text-left hover:bg-raised disabled:cursor-not-allowed disabled:opacity-50",
                      profile.active && "bg-raised",
                    )}
                  >
                    <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full bg-control text-[13px] font-semibold text-ink">
                      {profileInitial(profile.name)}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[13.5px] text-ink">{profile.name}</span>
                    {profile.active && <span className="text-[12px] text-success">{t("profiles.open")}</span>}
                    {profile.locked && <Lock size={13} className="shrink-0 text-ink-secondary" aria-label={t("profiles.locked")} />}
                  </button>
                </li>
              ))}
            </ul>
            <button
              type="button"
              disabled={busy}
              onClick={() => { setError(null); setView({ kind: "new" }); }}
              className="flex items-center gap-2 rounded-xl px-3 py-2 text-[13.5px] text-ink-secondary hover:bg-raised hover:text-ink"
            >
              <Plus size={16} /> {t("profiles.switcher.new")}
            </button>
            {state.emailSignIn && state.switchable && (
              <button
                type="button"
                disabled={busy}
                onClick={() => { setError(null); setView({ kind: "email" }); }}
                className="flex items-center gap-2 rounded-xl px-3 py-2 text-[13.5px] text-ink-secondary hover:bg-raised hover:text-ink"
              >
                <Mail size={16} /> {t("profiles.email.title")}
              </button>
            )}
          </>
        )}

        {view.kind === "email" && (
          <ProfileEmailSignIn bridge={bridge} provider={state.emailMode} activeProfileId={state.activeProfileId} onBack={() => setView({ kind: "list" })} />
        )}

        {view.kind === "pin" && (
          <form
            className="flex flex-col gap-2"
            onSubmit={(event) => { event.preventDefault(); void enter(view.profile, pin); }}
          >
            <input
              type="password"
              inputMode="numeric"
              autoComplete="off"
              autoFocus
              maxLength={6}
              value={pin}
              onChange={(event) => setPin(pinInput(event.target.value))}
              placeholder={t("profiles.passcodeFor", { name: view.profile.name })}
              aria-label={t("profiles.passcodeFor", { name: view.profile.name })}
              className={cn(INPUT, "text-center tracking-[0.4em]")}
            />
            <div className="flex justify-end gap-2">
              {state.emailSignIn && (
                <button type="button" className="mr-auto text-[12.5px] text-accent hover:underline" disabled={busy} onClick={() => setView({ kind: "email" })}>
                  {t("profiles.email.recover")}
                </button>
              )}
              <button type="button" className={BUTTON} disabled={busy} onClick={() => setView({ kind: "list" })}>{t("profiles.switcher.back")}</button>
              <button type="submit" className={BUTTON} disabled={busy || pin.length < 4 || pinRule !== null}>
                {busy ? <Loader2 size={13} className="animate-spin" /> : t("profiles.unlock")}
              </button>
            </div>
          </form>
        )}

        {view.kind === "new" && (
          <form className="flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); void create(); }}>
            <input autoFocus value={name} maxLength={60} onChange={(event) => setName(event.target.value)} placeholder={t("profiles.create.name")} aria-label={t("profiles.create.name")} className={INPUT} />
            <input
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              maxLength={6}
              value={newPin}
              onChange={(event) => setNewPin(pinInput(event.target.value))}
              placeholder={t("profiles.create.passcode")}
              aria-label={t("profiles.create.passcode")}
              className={INPUT}
            />
            {pinRule && <p className="text-[12px] text-danger">{t("profiles.passcodeRule")}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" className={BUTTON} disabled={busy} onClick={() => setView({ kind: "list" })}>{t("profiles.switcher.back")}</button>
              <button type="submit" className={BUTTON} disabled={busy || !name.trim() || pinRule !== null || !state.switchable}>
                {busy ? <Loader2 size={13} className="animate-spin" /> : t("profiles.switcher.createAndOpen")}
              </button>
            </div>
          </form>
        )}

        {error && <p role="alert" className="text-[12.5px] text-danger">{error}</p>}
      </div>
    </div>
  );
}
