// "Sign in with Gmail" for local profiles (electron/profile-email-signin.mjs):
// an emailed 8-digit code proves the address, then the desktop opens the
// profile bound to it or creates a new, empty one. A new profile (or one
// whose PIN was forgotten) is offered an optional PIN for quick unlock.
//
// mode "link" binds a proven address to the open profile instead.
//
// The email only chooses which profile folder opens; it is never sent to the
// profile's server or its engines.
import { useState } from "react";
import { Loader2 } from "lucide-react";

import { t } from "@/lib/i18n";
import { pinInput, pinProblem, profileErrorMessage } from "@/lib/profiles";

const INPUT = "w-full rounded-lg border border-hairline/40 bg-inset px-3 py-2 text-[13px] text-ink placeholder:text-ink-secondary focus:outline-none";
const BUTTON = "shrink-0 cursor-pointer rounded-lg bg-control px-3 py-2 text-[13px] font-medium text-ink hover:bg-raised-hover disabled:cursor-not-allowed disabled:opacity-50";

type Step = "email" | "code" | "pin" | "account" | "waiting";

/** Digits only, the 8 the account service sends. */
export function otpInput(value: string): string {
  return value.replace(/\D/g, "").slice(0, 8);
}

/** After the code is checked: offer a PIN to a new profile, or to one
 * whose owner came back in by email (they may have forgotten it). */
export function needsPinStep(result: Pick<DesktopEmailProfileResult, "created" | "locked">): boolean {
  return result.created || result.locked;
}

export function ProfileEmailSignIn({
  bridge,
  mode = "signin",
  provider = "code",
  activeProfileId,
  onBack,
  onLinked,
}: {
  bridge: DesktopProfilesBridge;
  mode?: "signin" | "link";
  /** "supabase": password, new account or emailed link; "code": emailed code */
  provider?: DesktopProfilesState["emailMode"];
  activeProfileId: string | null;
  onBack?: () => void;
  onLinked?: (state: DesktopProfilesState) => void;
}) {
  const [step, setStep] = useState<Step>(provider === "supabase" ? "account" : "email");
  const [password, setPassword] = useState("");
  const [ticket, setTicket] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [pin, setPin] = useState("");
  const [result, setResult] = useState<DesktopEmailProfileResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (cause) {
      setError(profileErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  // The proven email opens the profile once without its PIN; on success the
  // desktop replaces this window with that profile's own.
  const open = async (target: DesktopEmailProfileResult) => {
    if (target.profileId === activeProfileId) return;
    await bridge.switch(target.profileId);
  };

  const sendCode = () => run(async () => {
    const sent = await bridge.emailStart(email);
    setEmail(sent.email);
    setCode("");
    setStep("code");
  });

  const verify = () => run(async () => {
    if (mode === "link") {
      onLinked?.(await bridge.linkEmail(email, code));
      return;
    }
    const proven = await bridge.findOrCreateByEmail(email, code);
    setResult(proven);
    if (needsPinStep(proven)) {
      setPin("");
      setStep("pin");
      return;
    }
    await open(proven);
  });

  // After Supabase signs the person in (now, or once the emailed link is
  // opened): link, or offer a PIN, or open that profile.
  const signedIn = async (proven: DesktopEmailProfileResult) => {
    if (mode === "link") {
      onLinked?.(proven.state);
      return;
    }
    setResult(proven);
    if (needsPinStep(proven)) {
      setPin("");
      setStep("pin");
      return;
    }
    await open(proven);
  };

  const account = (method: "password" | "signup" | "link") => run(async () => {
    const started = await bridge.accountStart({ method, email, password, link: mode === "link" });
    setPassword("");
    if (started.status === "signed-in") return signedIn(started.result);
    setEmail(started.email);
    setTicket(started.ticket);
    setStep("waiting");
    try {
      await signedIn(await bridge.accountWait(started.ticket));
    } catch (cause) {
      setStep("account");
      throw cause;
    } finally {
      setTicket(null);
    }
  });

  const finish = (withPin: boolean) => run(async () => {
    if (!result) return;
    if (withPin && pin) await bridge.setPinAfterEmail(result.profileId, pin);
    await open(result);
  });

  return (
    <div className="flex flex-col gap-2">
      {step === "account" && (
        <form className="flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); void account("password"); }}>
          <input
            type="email"
            autoComplete="email"
            autoFocus
            maxLength={254}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder={t("profiles.email.placeholder")}
            aria-label={t("profiles.email.label")}
            className={INPUT}
          />
          <input
            type="password"
            autoComplete="current-password"
            maxLength={256}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder={t("profiles.account.password")}
            aria-label={t("profiles.account.password")}
            className={INPUT}
          />
          <div className="flex flex-wrap justify-end gap-2">
            {onBack && <button type="button" className={BUTTON} disabled={busy} onClick={onBack}>{t("profiles.switcher.back")}</button>}
            <button type="button" className={BUTTON} disabled={busy || !email.trim()} onClick={() => void account("link")}>
              {t("profiles.account.magicLink")}
            </button>
            <button type="button" className={BUTTON} disabled={busy || !email.trim() || password.length < 6} onClick={() => void account("signup")}>
              {t("profiles.account.create")}
            </button>
            <button type="submit" className={BUTTON} disabled={busy || !email.trim() || !password}>
              {busy ? <Loader2 size={13} className="animate-spin" /> : mode === "link" ? t("profiles.email.link") : t("profiles.email.signIn")}
            </button>
          </div>
        </form>
      )}

      {step === "waiting" && (
        <div className="flex flex-col gap-2">
          <p role="status" className="flex items-center gap-2 text-[12.5px] text-ink-secondary">
            <Loader2 size={13} className="animate-spin" /> {t("profiles.account.checkEmail", { email })}
          </p>
          <div className="flex justify-end">
            <button type="button" className={BUTTON} onClick={() => { if (ticket) void bridge.accountCancel(ticket); setStep("account"); }}>
              {t("profiles.cancel")}
            </button>
          </div>
        </div>
      )}

      {step === "email" && (
        <form className="flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); void sendCode(); }}>
          <input
            type="email"
            autoComplete="email"
            autoFocus
            maxLength={254}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder={t("profiles.email.placeholder")}
            aria-label={t("profiles.email.label")}
            className={INPUT}
          />
          <div className="flex justify-end gap-2">
            {onBack && <button type="button" className={BUTTON} disabled={busy} onClick={onBack}>{t("profiles.switcher.back")}</button>}
            <button type="submit" className={BUTTON} disabled={busy || !email.trim()}>
              {busy ? <Loader2 size={13} className="animate-spin" /> : t("profiles.email.send")}
            </button>
          </div>
        </form>
      )}

      {step === "code" && (
        <form className="flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); void verify(); }}>
          <p className="text-[12.5px] text-ink-secondary">{t("profiles.email.sent", { email })}</p>
          <input
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            maxLength={8}
            value={code}
            onChange={(event) => setCode(otpInput(event.target.value))}
            placeholder="12345678"
            aria-label={t("profiles.email.code")}
            className={`${INPUT} text-center tracking-[0.35em]`}
          />
          <div className="flex justify-end gap-2">
            <button type="button" className={BUTTON} disabled={busy} onClick={() => setStep("email")}>{t("profiles.switcher.back")}</button>
            <button type="submit" className={BUTTON} disabled={busy || code.length !== 8}>
              {busy ? <Loader2 size={13} className="animate-spin" /> : mode === "link" ? t("profiles.email.link") : t("profiles.email.signIn")}
            </button>
          </div>
        </form>
      )}

      {step === "pin" && result && (
        <form className="flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); void finish(true); }}>
          <p className="text-[12.5px] text-ink-secondary">
            {result.created ? t("profiles.email.welcome", { name: result.name }) : t("profiles.email.newPin", { name: result.name })}
          </p>
          <input
            type="password"
            inputMode="numeric"
            autoComplete="new-password"
            autoFocus
            maxLength={6}
            value={pin}
            onChange={(event) => setPin(pinInput(event.target.value))}
            placeholder={t("profiles.create.passcode")}
            aria-label={t("profiles.create.passcode")}
            className={`${INPUT} text-center tracking-[0.4em]`}
          />
          {pinProblem(pin) && <p className="text-[12px] text-danger">{t("profiles.passcodeRule")}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className={BUTTON} disabled={busy} onClick={() => void finish(false)}>{t("profiles.email.skipPin")}</button>
            <button type="submit" className={BUTTON} disabled={busy || !pin || pinProblem(pin) !== null}>
              {busy ? <Loader2 size={13} className="animate-spin" /> : t("profiles.lock.save")}
            </button>
          </div>
        </form>
      )}

      {error && <p role="alert" className="text-[12.5px] text-danger">{error}</p>}
    </div>
  );
}
