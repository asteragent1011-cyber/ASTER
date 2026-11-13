import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createProfileEmailSignIn } from "./profile-email-signin.mjs";
import { createProfile, ensureProfiles, readRegistry, updateProfile } from "./profiles.mjs";
import { writeFileSync } from "node:fs";
import { createSupabaseAuth, desktopSupabaseConfig, looksLikeSecretKey, readSupabaseFile, supabaseConfig } from "./supabase-auth.mjs";

const ANON = "sb_publishable_test_key";
const USERS = { sam: "11111111-1111-4111-8111-111111111111", kai: "22222222-2222-4222-8222-222222222222" };

/** A stand-in for Supabase's GoTrue REST: password grant, sign-up (with or
 * without email confirmation), magic link (PKCE), pkce and refresh grants. */
async function fakeSupabase({ confirmSignups = true } = {}) {
  const calls = [];
  const accounts = new Map([["sam@gmail.com", { id: USERS.sam, password: "hunter22", confirmed: true }]]);
  const codes = new Map(); // auth code -> { email, challenge }
  const sent = []; // emailed links: { email, redirectTo, code }
  const session = (email) => ({
    access_token: `at-${email}-${calls.length}`, refresh_token: `rt-${email}`, expires_in: 3600,
    user: { id: accounts.get(email).id, email, email_confirmed_at: accounts.get(email).confirmed ? "2026-11-13T00:00:00Z" : null },
  });
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const url = new URL(req.url, "http://x");
    calls.push({ path: url.pathname, grant: url.searchParams.get("grant_type"), apikey: req.headers.apikey, body });
    const send = (status, payload) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(payload)); };
    if (req.headers.apikey !== ANON) return send(401, { msg: "Invalid API key" });
    const grant = url.searchParams.get("grant_type");
    if (url.pathname === "/auth/v1/token" && grant === "password") {
      const account = accounts.get(body.email);
      if (!account || account.password !== body.password) return send(400, { error_code: "invalid_credentials", msg: "Invalid login credentials" });
      return send(200, session(body.email));
    }
    if (url.pathname === "/auth/v1/token" && grant === "refresh_token") {
      const email = String(body.refresh_token).slice(3);
      return accounts.has(email) ? send(200, session(email)) : send(400, { msg: "Invalid Refresh Token" });
    }
    if (url.pathname === "/auth/v1/token" && grant === "pkce") {
      const pending = codes.get(body.auth_code);
      const { createHash } = await import("node:crypto");
      if (!pending || createHash("sha256").update(body.code_verifier).digest("base64url") !== pending.challenge) {
        return send(400, { msg: "invalid flow state" });
      }
      codes.delete(body.auth_code);
      accounts.get(pending.email).confirmed = true;
      return send(200, session(pending.email));
    }
    const emailLink = (email) => {
      const code = `code-${codes.size + sent.length}`;
      codes.set(code, { email, challenge: body.code_challenge });
      sent.push({ email, redirectTo: url.searchParams.get("redirect_to"), code });
    };
    if (url.pathname === "/auth/v1/signup") {
      if (accounts.has(body.email)) return send(422, { error_code: "user_already_exists", msg: "User already registered" });
      accounts.set(body.email, { id: USERS.kai, password: body.password, confirmed: !confirmSignups });
      if (!confirmSignups) return send(200, session(body.email));
      emailLink(body.email);
      return send(200, { id: USERS.kai, email: body.email });
    }
    if (url.pathname === "/auth/v1/otp") {
      if (!accounts.has(body.email)) accounts.set(body.email, { id: USERS.kai, password: null, confirmed: false });
      emailLink(body.email);
      return send(200, {});
    }
    send(404, {});
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, calls, sent, accounts, close: () => new Promise((r) => server.close(r)) };
}

async function freePort() {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** What the browser does when the person clicks the emailed link. */
async function openEmailedLink(link) {
  const target = new URL(link.redirectTo);
  target.searchParams.set("code", link.code);
  const response = await fetch(target);
  return response.text();
}

function root() {
  const dir = mkdtempSync(path.join(tmpdir(), "aster-supabase-"));
  test.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = path.join(dir, ".aster");
  ensureProfiles(r);
  return r;
}

test("reads ASTER_SUPABASE_* (or SUPABASE_*), and refuses a secret key", () => {
  assert.deepEqual(supabaseConfig({ ASTER_SUPABASE_URL: "https://abc.supabase.co", ASTER_SUPABASE_ANON_KEY: "sb_publishable_x" }), { url: "https://abc.supabase.co", anonKey: "sb_publishable_x" });
  assert.deepEqual(supabaseConfig({ SUPABASE_URL: "https://abc.supabase.co/", SUPABASE_ANON_KEY: "sb_publishable_y" }), { url: "https://abc.supabase.co", anonKey: "sb_publishable_y" });
  assert.equal(supabaseConfig({ ASTER_SUPABASE_URL: "http://abc.supabase.co", ASTER_SUPABASE_ANON_KEY: "k" }), null);
  assert.equal(supabaseConfig({ ASTER_SUPABASE_URL: "https://abc.supabase.co" }), null);
  const original = console.warn;
  console.warn = () => {};
  try {
    assert.equal(supabaseConfig({ ASTER_SUPABASE_URL: "https://abc.supabase.co", ASTER_SUPABASE_ANON_KEY: "sb_secret_abc" }), null);
  } finally {
    console.warn = original;
  }
  const serviceJwt = ["x", Buffer.from(JSON.stringify({ role: "service_role" })).toString("base64url"), "y"].join(".");
  assert.equal(looksLikeSecretKey(serviceJwt), true);
  assert.equal(looksLikeSecretKey("sb_publishable_abc"), false);
});

test("password sign-in, refresh, and readable errors", async () => {
  const fake = await fakeSupabase();
  try {
    const auth = createSupabaseAuth({ url: fake.url, anonKey: ANON, callbackPort: await freePort() });
    const session = await auth.signInWithPassword("sam@gmail.com", "hunter22");
    assert.equal(session.userId, USERS.sam);
    assert.equal(session.email, "sam@gmail.com");
    assert.equal(session.emailConfirmed, true);
    assert.ok(session.expiresAt > Date.now());
    assert.equal((await auth.refresh(session.refreshToken)).userId, USERS.sam);
    await assert.rejects(auth.signInWithPassword("sam@gmail.com", "nope"), /do not match/);
    assert.ok(fake.calls.every((call) => call.apikey === ANON));
  } finally {
    await fake.close();
  }
});

test("Gmail sign-in creates one profile per Supabase user, reopens it, and recovers a forgotten PIN", async () => {
  const fake = await fakeSupabase();
  try {
    const r = root();
    const signIn = createProfileEmailSignIn({ root: r, supabase: { url: fake.url, anonKey: ANON } });
    assert.equal(signIn.mode(), "supabase");
    const first = await signIn.startAccount({ method: "password", email: "Sam@Gmail.com", password: "hunter22" });
    assert.equal(first.status, "signed-in");
    assert.equal(first.result.created, true);
    assert.equal(first.result.session.userId, USERS.sam);
    const stored = readRegistry(r).profiles.find((p) => p.id === first.result.profileId);
    assert.equal(stored.email, "sam@gmail.com");
    assert.equal(stored.supabaseUserId, USERS.sam);

    // forgot PIN: signing in again opens the same profile once without it
    updateProfile(r, stored.id, { passcode: "1234" });
    const again = await signIn.startAccount({ method: "password", email: "sam@gmail.com", password: "hunter22" });
    assert.equal(again.result.profileId, stored.id);
    assert.equal(again.result.created, false);
    assert.equal(again.result.locked, true);
    assert.equal(signIn.consumeGrant(stored.id), true);
    assert.equal(signIn.consumeGrant(stored.id), false);
    assert.equal(readRegistry(r).profiles.filter((p) => p.supabaseUserId === USERS.sam).length, 1);
  } finally {
    await fake.close();
  }
});

test("sign-up and magic link wait for the emailed link, then exchange the PKCE code", async () => {
  const fake = await fakeSupabase();
  try {
    const r = root();
    const port = await freePort();
    const signIn = createProfileEmailSignIn({ root: r, supabaseAuth: createSupabaseAuth({ url: fake.url, anonKey: ANON, callbackPort: port }) });
    const started = await signIn.startAccount({ method: "signup", email: "kai@gmail.com", password: "secret12" });
    assert.equal(started.status, "check-email");
    assert.equal(fake.sent.at(-1).redirectTo, `http://127.0.0.1:${port}/callback`);
    const waiting = signIn.waitAccount(started.ticket);
    assert.match(await openEmailedLink(fake.sent.at(-1)), /Signed in/);
    const result = await waiting;
    assert.equal(result.created, true);
    assert.equal(result.session.userId, USERS.kai);
    assert.equal(fake.calls.find((call) => call.grant === "pkce").body.code_verifier.length > 40, true);

    const link = await signIn.startAccount({ method: "link", email: "kai@gmail.com" });
    assert.equal(link.status, "check-email");
    const reopened = signIn.waitAccount(link.ticket);
    await openEmailedLink(fake.sent.at(-1));
    assert.equal((await reopened).profileId, result.profileId);
  } finally {
    await fake.close();
  }
});

test("a stolen code without this Mac's verifier, an unconfirmed address, and a taken email all fail", async () => {
  const fake = await fakeSupabase({ confirmSignups: false });
  try {
    const r = root();
    const port = await freePort();
    const auth = createSupabaseAuth({ url: fake.url, anonKey: ANON, callbackPort: port });
    const signIn = createProfileEmailSignIn({ root: r, supabaseAuth: auth });
    // confirmation off in Supabase: an unconfirmed sign-up proves nothing
    fake.accounts.set("ghost@gmail.com", { id: "33333333-3333-4333-8333-333333333333", password: "secret12", confirmed: false });
    await assert.rejects(signIn.startAccount({ method: "password", email: "ghost@gmail.com", password: "secret12" }), /Confirm your email/);
    assert.equal(readRegistry(r).profiles.some((p) => p.email === "ghost@gmail.com"), false);

    // a profile already bound to another account is never taken over by email
    createProfile(r, { name: "Sam", email: "sam@gmail.com", supabaseUserId: USERS.kai });
    await assert.rejects(signIn.startAccount({ method: "password", email: "sam@gmail.com", password: "hunter22" }), /different account/);

    // the code alone cannot be exchanged without the verifier held here
    const exchange = await fetch(`${fake.url}/auth/v1/token?grant_type=pkce`, {
      method: "POST", headers: { apikey: ANON, "content-type": "application/json" },
      body: JSON.stringify({ auth_code: "code-0", code_verifier: "guess" }),
    });
    assert.equal(exchange.status, 400);
  } finally {
    await fake.close();
  }
});

test("linking binds the open profile only", async () => {
  const fake = await fakeSupabase();
  try {
    const r = root();
    const signIn = createProfileEmailSignIn({ root: r, supabase: { url: fake.url, anonKey: ANON } });
    const linked = await signIn.startAccount({ method: "password", email: "sam@gmail.com", password: "hunter22", linkTo: "default" });
    assert.equal(linked.result.profileId, "default");
    assert.equal(readRegistry(r).profiles.find((p) => p.id === "default").supabaseUserId, USERS.sam);
    const other = createProfile(r, { name: "Other" });
    await assert.rejects(signIn.startAccount({ method: "password", email: "sam@gmail.com", password: "hunter22", linkTo: other.id }), /already opens another profile/);
  } finally {
    await fake.close();
  }
});

test("a Finder-launched app reads ~/.aster/supabase.json; the environment still wins", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "aster-supabase-file-"));
  test.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "supabase.json");
  assert.equal(desktopSupabaseConfig(file, {}), null);
  writeFileSync(file, JSON.stringify({ ASTER_SUPABASE_URL: "https://abc.supabase.co", ASTER_SUPABASE_ANON_KEY: "sb_publishable_file" }));
  assert.deepEqual(desktopSupabaseConfig(file, {}), { url: "https://abc.supabase.co", anonKey: "sb_publishable_file" });
  assert.deepEqual(desktopSupabaseConfig(file, { ASTER_SUPABASE_URL: "https://env.supabase.co", ASTER_SUPABASE_ANON_KEY: "sb_publishable_env" }),
    { url: "https://env.supabase.co", anonKey: "sb_publishable_env" });
  writeFileSync(file, JSON.stringify({ url: "https://short.supabase.co", anonKey: "sb_publishable_short", ignored: "x" }));
  assert.deepEqual(readSupabaseFile(file), { ASTER_SUPABASE_URL: "https://short.supabase.co", ASTER_SUPABASE_ANON_KEY: "sb_publishable_short" });
  writeFileSync(file, "{broken");
  assert.equal(desktopSupabaseConfig(file, {}), null);
  // a secret key in the file is refused too
  writeFileSync(file, JSON.stringify({ url: "https://abc.supabase.co", anonKey: "sb_secret_nope" }));
  const original = console.warn;
  console.warn = () => {};
  try {
    assert.equal(desktopSupabaseConfig(file, {}), null);
  } finally {
    console.warn = original;
  }
});
