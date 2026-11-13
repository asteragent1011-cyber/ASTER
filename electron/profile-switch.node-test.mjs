import assert from "node:assert/strict";
import test from "node:test";

import { createProfileSwitcher } from "./profile-switch.mjs";

function fixture({ failStart = new Set(), passcodes = {}, stopResult = true } = {}) {
  const events = [];
  let active = "default";
  let lease = "default";
  let server = "default";
  const switcher = createProfileSwitcher({
    getActive: () => active,
    verify: async (id, passcode) => {
      if (passcodes[id] && passcodes[id] !== passcode) throw new Error("Wrong passcode");
    },
    saveRendererState: async (id) => events.push(`save:${id}`),
    showSwitching: async () => events.push("switching"),
    stopServer: async () => {
      events.push(`stop:${server}`);
      server = null;
      return stopResult;
    },
    releaseLease: () => {
      events.push(`release:${lease}`);
      lease = null;
    },
    acquireLease: (id) => {
      assert.equal(lease, null, "never two leases at once");
      events.push(`acquire:${id}`);
      lease = id;
    },
    setActive: (id) => {
      active = id;
      events.push(`active:${id}`);
    },
    startServer: async () => {
      assert.equal(server, null, "never two servers at once");
      if (failStart.has(lease)) return false;
      server = lease;
      events.push(`start:${lease}`);
      return true;
    },
    restoreRendererState: async (id) => events.push(`restore:${id}`),
  });
  return { switcher, events, state: () => ({ active, lease, server }) };
}

test("a switch stops the old server and lease before the next profile's start", async () => {
  const f = fixture();
  assert.deepEqual(await f.switcher.switchTo("sam"), { switched: true, activeProfileId: "sam" });
  assert.deepEqual(f.events, [
    "save:default", "switching", "stop:default", "release:default",
    "acquire:sam", "active:sam", "start:sam", "restore:sam",
  ]);
  assert.deepEqual(f.state(), { active: "sam", lease: "sam", server: "sam" });
});

test("a wrong passcode leaves the running profile untouched", async () => {
  const f = fixture({ passcodes: { sam: "1234" } });
  await assert.rejects(f.switcher.switchTo("sam", { passcode: "0000" }), /Wrong passcode/);
  assert.deepEqual(f.events, []);
  assert.deepEqual(f.state(), { active: "default", lease: "default", server: "default" });
  await f.switcher.switchTo("sam", { passcode: "1234" });
  assert.equal(f.state().server, "sam");
});

test("a profile that fails to start hands the app back to the previous one", async () => {
  const f = fixture({ failStart: new Set(["broken"]) });
  await assert.rejects(f.switcher.switchTo("broken"), /did not start/);
  assert.deepEqual(f.state(), { active: "default", lease: "default", server: "default" });
  assert.deepEqual(f.events.slice(-5), ["release:broken", "acquire:default", "active:default", "start:default", "restore:default"]);
});

test("a server that will not stop blocks the switch before any lease changes", async () => {
  const f = fixture({ stopResult: false });
  await assert.rejects(f.switcher.switchTo("sam"), /did not stop/);
  assert.equal(f.state().lease, "default");
  assert.equal(f.events.includes("acquire:sam"), false);
});

test("switching to the open profile is a no-op unless a restart is asked for", async () => {
  const f = fixture();
  assert.deepEqual(await f.switcher.switchTo("default"), { switched: false, activeProfileId: "default" });
  assert.deepEqual(f.events, []);
  await f.switcher.switchTo("default", { restart: true });
  assert.deepEqual(f.state(), { active: "default", lease: "default", server: "default" });
  assert.ok(f.events.includes("stop:default") && f.events.includes("start:default"));
});

test("restarting the open locked profile needs no passcode; switching to it still does", async () => {
  const f = fixture({ passcodes: { default: "1234" } });
  await f.switcher.switchTo("default", { restart: true });
  assert.equal(f.state().server, "default");
  await f.switcher.switchTo("sam");
  await assert.rejects(f.switcher.switchTo("default"), /Wrong passcode/);
  assert.equal(f.state().server, "sam");
});

test("one switch at a time", async () => {
  const f = fixture();
  const first = f.switcher.switchTo("sam");
  await assert.rejects(f.switcher.switchTo("alex"), /already in progress/);
  await first;
  assert.equal(f.switcher.busy, false);
});
