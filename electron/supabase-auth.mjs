// Supabase Auth (GoTrue REST) for local profile sign-in, without the
// supabase-js bundle: email + password, sign-up, and a magic link that comes
// back to this Mac through a one-shot loopback callback.
//
// Links use the PKCE flow: the email link redirects to
// http://127.0.0.1:<port>/callback?code=…, and only this process (which holds
// the code verifier) can exchange that code for a session. The default
// Supabase email templates work as they are; nothing needs a paid plan.
//
// Only the publishable (anon) key is ever used here. The secret key bypasses
// Row-Level Security and must never be shipped in the app.
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";

export const SUPABASE_URL_ENV = ["ASTER_SUPABASE_URL", "SUPABASE_URL"];
export const SUPABASE_ANON_KEY_ENV = ["ASTER_SUPABASE_ANON_KEY", "SUPABASE_ANON_KEY"];
/** Add http://127.0.0.1:47821/callback to Supabase → Auth → URL Configuration
 * → Redirect URLs. Fixed, so that allow-list entry can be exact. */
export const DEFAULT_CALLBACK_PORT = 47821;
const MAGIC_LINK_TIMEOUT_MS = 10 * 60_000;

export class SupabaseAuthError extends Error {
  constructor(message, status = 0, code = "") {
    super(message);
    this.name = "SupabaseAuthError";
    this.status = status;
    this.code = code;
  }
}

function first(environment, names) {
  for (const name of names) {
    const value = environment[name]?.trim();
    if (value) return value;
  }
  return "";
}

/** https://<ref>.supabase.co (any https origin, or loopback http for tests). */
export function normalizeSupabaseURL(value) {
  let parsed;
  try {
    parsed = new URL(String(value ?? "").trim());
  } catch {
    return "";
  }
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname);
  if ((parsed.protocol !== "https:" && !(parsed.protocol === "http:" && loopback)) || parsed.username || parsed.password) return "";
  if (parsed.pathname !== "/" || parsed.search || parsed.hash) return "";
  return parsed.origin;
}

/** Publishable/anon keys only. A secret or service-role key is refused so it
 * can never end up in the app by a mistaken environment variable. */
export function looksLikeSecretKey(key) {
  if (key.startsWith("sb_secret_")) return true;
  // legacy JWT keys carry their role in the payload
  const parts = key.split(".");
  if (parts.length === 3) {
    try {
      return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"))?.role === "service_role";
    } catch {
      return false;
    }
  }
  return false;
}

/** ~/.aster/supabase.json — the same two settings as the environment
 * variables, for an app launched from Finder or the Dock (which never sees a
 * shell's exports). Environment variables win over the file. Only the
 * publishable key belongs here; a secret key is refused like everywhere. */
export const SUPABASE_FILE_NAME = "supabase.json";

export function readSupabaseFile(path, fs = { readFileSync }) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(path, "utf8"));
  } catch {
    return {};
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out = {};
  for (const name of [...SUPABASE_URL_ENV, ...SUPABASE_ANON_KEY_ENV]) {
    if (typeof raw[name] === "string") out[name] = raw[name];
  }
  // also accept the short spellings { "url": …, "anonKey": … }
  if (typeof raw.url === "string") out.ASTER_SUPABASE_URL ??= raw.url;
  if (typeof raw.anonKey === "string") out.ASTER_SUPABASE_ANON_KEY ??= raw.anonKey;
  return out;
}

/** The desktop's Supabase settings: environment first, then the file. */
export function desktopSupabaseConfig(filePath, environment = process.env) {
  const fromEnv = supabaseConfig(environment, { quiet: true });
  if (fromEnv) return fromEnv;
  return supabaseConfig(readSupabaseFile(filePath));
}

export function supabaseConfig(environment = process.env, { quiet = false } = {}) {
  const url = normalizeSupabaseURL(first(environment, SUPABASE_URL_ENV));
  const anonKey = first(environment, SUPABASE_ANON_KEY_ENV);
  if (!url || !anonKey || anonKey.length > 4096 || /\s/.test(anonKey)) return null;
  if (looksLikeSecretKey(anonKey)) {
    if (!quiet) console.warn("[supabase] refusing a secret/service-role key: set the publishable (anon) key instead");
    return null;
  }
  return { url, anonKey };
}

export function pkcePair() {
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

/** What ASTER keeps of a session: tokens, expiry and who it is. */
export function sessionFrom(payload, now = Date.now()) {
  const user = payload?.user;
  const accessToken = payload?.access_token;
  const refreshToken = payload?.refresh_token;
  if (typeof accessToken !== "string" || typeof refreshToken !== "string" || !user || typeof user.id !== "string") return null;
  const expiresIn = Number(payload.expires_in);
  return {
    accessToken,
    refreshToken,
    userId: user.id,
    email: typeof user.email === "string" ? user.email.trim().toLowerCase() : "",
    // An unconfirmed address proves nothing about who owns it.
    emailConfirmed: Boolean(user.email_confirmed_at || user.confirmed_at),
    expiresAt: Number.isFinite(Number(payload.expires_at)) && Number(payload.expires_at) > 0
      ? Number(payload.expires_at) * 1000
      : now + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 3600) * 1000,
  };
}

function authMessage(status, body) {
  const code = String(body?.error_code ?? body?.code ?? body?.error ?? "");
  const raw = String(body?.msg ?? body?.error_description ?? body?.message ?? "");
  if (code === "invalid_credentials" || /invalid login credentials/i.test(raw)) return "That email and password do not match.";
  if (code === "email_not_confirmed" || /email not confirmed/i.test(raw)) return "Confirm your email first: open the link Supabase sent you.";
  if (code === "user_already_exists" || /already registered/i.test(raw)) return "That email already has an account. Sign in instead.";
  if (code === "weak_password" || /password should be/i.test(raw)) return "Choose a longer password (at least 6 characters).";
  if (status === 429 || code === "over_email_send_rate_limit" || code === "over_request_rate_limit") return "Too many tries. Wait a minute, then try again.";
  if (/redirect/i.test(raw)) return "Supabase refused the sign-in link address. Add http://127.0.0.1:47821/callback to Auth → URL Configuration → Redirect URLs.";
  return raw && raw.length < 200 ? raw : `Supabase sign-in failed (HTTP ${status}).`;
}

/**
 * @param {{ url: string, anonKey: string, fetchImpl?: typeof fetch, now?: () => number,
 *   callbackPort?: number, magicLinkTimeoutMs?: number }} options
 */
export function createSupabaseAuth({ url, anonKey, fetchImpl = globalThis.fetch, now = Date.now, callbackPort = DEFAULT_CALLBACK_PORT, magicLinkTimeoutMs = MAGIC_LINK_TIMEOUT_MS }) {
  async function call(path, body, { query = {} } = {}) {
    const target = new URL(`/auth/v1/${path}`, url);
    for (const [key, value] of Object.entries(query)) target.searchParams.set(key, value);
    let response;
    try {
      response = await fetchImpl(target, {
        method: "POST",
        headers: { apikey: anonKey, authorization: `Bearer ${anonKey}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new SupabaseAuthError("Supabase cannot be reached. Check your connection, or unlock with your PIN.");
    }
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new SupabaseAuthError(authMessage(response.status, payload), response.status, String(payload?.error_code ?? ""));
    return payload;
  }

  function requireSession(payload) {
    const session = sessionFrom(payload, now());
    if (!session) throw new SupabaseAuthError("Supabase answered without a session.");
    return session;
  }

  // One pending link at a time; a new request replaces the old one.
  let pending = null;

  function listenForCode(state) {
    return new Promise((resolve, reject) => {
      const server = createServer((req, res) => {
        const requestUrl = new URL(req.url ?? "/", `http://127.0.0.1:${callbackPort}`);
        if (requestUrl.pathname !== "/callback") {
          res.writeHead(404, { connection: "close" }).end();
          return;
        }
        const code = requestUrl.searchParams.get("code");
        const failure = requestUrl.searchParams.get("error_description") ?? requestUrl.searchParams.get("error");
        // No keep-alive: a reused socket would reach this listener after it
        // closed, and a later link's request would never get to the new one.
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", connection: "close" });
        res.end(`<!doctype html><meta charset="utf-8"><title>ASTER</title><body style="font:16px -apple-system,system-ui;background:#070707;color:#fcfcfc;display:grid;place-items:center;height:100vh;margin:0"><p>${code ? "Signed in. You can close this tab and return to ASTER." : "This sign-in link did not work. Return to ASTER and try again."}</p>`);
        if (!code && !failure) return;
        finish(code ? null : new SupabaseAuthError(String(failure).slice(0, 200)), code);
      });
      const timer = setTimeout(() => finish(new SupabaseAuthError("The sign-in link expired. Ask for a new one.")), magicLinkTimeoutMs);
      timer.unref?.();
      let done = false;
      function finish(error, code) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        server.close();
        server.closeIdleConnections?.();
        if (error) reject(error);
        else resolve(code);
      }
      state.cancel = () => finish(new SupabaseAuthError("Sign-in was cancelled."));
      server.once("error", (error) => finish(new SupabaseAuthError(
        error?.code === "EADDRINUSE" ? `Port ${callbackPort} is busy, so the sign-in link cannot return to ASTER. Use your password instead.` : "The sign-in link listener could not start.",
      )));
      server.listen(callbackPort, "127.0.0.1", () => state.ready?.());
    });
  }

  /** Start a link flow: listen first, then ask Supabase to send the email. */
  async function emailLink(send) {
    pending?.cancel?.();
    const { verifier, challenge } = pkcePair();
    const state = {};
    pending = state;
    const ready = new Promise((resolve) => { state.ready = resolve; });
    const code = listenForCode(state);
    code.catch(() => {});
    await Promise.race([ready, code]);
    const redirectTo = `http://127.0.0.1:${callbackPort}/callback`;
    try {
      await send({ challenge, redirectTo });
    } catch (error) {
      state.cancel();
      throw error;
    }
    return {
      /** Resolves once the person opens the link on this Mac. */
      session: code.then(async (authCode) => requireSession(await call("token", { auth_code: authCode, code_verifier: verifier }, { query: { grant_type: "pkce" } }))),
      cancel: () => state.cancel(),
    };
  }

  return {
    callbackURL: `http://127.0.0.1:${callbackPort}/callback`,

    async signInWithPassword(email, password) {
      return requireSession(await call("token", { email, password }, { query: { grant_type: "password" } }));
    },

    /** New account. With email confirmation on (Supabase's default), no
     * session comes back: the confirmation link returns here instead. */
    async signUp(email, password) {
      let immediate = null;
      const link = await emailLink(async ({ challenge, redirectTo }) => {
        const payload = await call("signup", { email, password, code_challenge: challenge, code_challenge_method: "s256" }, { query: { redirect_to: redirectTo } });
        immediate = sessionFrom(payload, now());
      });
      if (immediate) {
        link.cancel();
        return { session: Promise.resolve(immediate), immediate: true, cancel: () => {} };
      }
      return { ...link, immediate: false };
    },

    async sendMagicLink(email) {
      return emailLink(({ challenge, redirectTo }) =>
        call("otp", { email, create_user: true, code_challenge: challenge, code_challenge_method: "s256" }, { query: { redirect_to: redirectTo } }));
    },

    async refresh(refreshToken) {
      return requireSession(await call("token", { refresh_token: refreshToken }, { query: { grant_type: "refresh_token" } }));
    },

    cancelPending() {
      pending?.cancel?.();
      pending = null;
    },
  };
}
