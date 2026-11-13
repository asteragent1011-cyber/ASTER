// Switching profiles = replacing the harness, never re-pointing it.
//
// The running server, its engine CLIs and its data-directory lease all belong
// to one profile. A switch stops that server (the same teardown as quitting:
// queued turns stop, child CLIs are terminated), releases the lease, takes the
// next profile's lease, and starts a fresh server on that folder. If the next
// profile cannot start, the previous one is brought back so the person is
// never left without an app.
//
// main.mjs supplies every effect; this module only orders them.
export function createProfileSwitcher({
  getActive,
  verify,
  saveRendererState,
  showSwitching,
  stopServer,
  releaseLease,
  acquireLease,
  setActive,
  prepareProfile = async () => {},
  startServer,
  restoreRendererState,
  log = () => {},
}) {
  let busy = null;

  async function bringUp(id) {
    acquireLease(id);
    try {
      setActive(id);
      await prepareProfile(id);
      if (!(await startServer())) throw new Error("The profile's server did not start");
    } catch (error) {
      try {
        await stopServer();
      } finally {
        releaseLease();
      }
      throw error;
    }
  }

  async function run(target, { passcode, restart = false } = {}) {
    const previous = getActive();
    if (target === previous && !restart) return { switched: false, activeProfileId: previous };
    // A wrong passcode changes nothing, not even the renderer's drafts. An
    // internal restart of the open profile (new shared sign-in) needs none.
    if (!(restart && target === previous)) await verify(target, passcode);
    log(`profile switch ${previous} -> ${target}`);
    await saveRendererState(previous);
    await showSwitching();
    const stopped = await stopServer();
    if (stopped === false) {
      // A child that will not exit still has the folder open: taking the
      // next lease beside it would put two servers on one machine's data.
      throw new Error("The current profile's server did not stop; quit and reopen ASTER");
    }
    releaseLease();
    try {
      await bringUp(target);
    } catch (error) {
      log(`profile ${target} failed to start: ${error?.message ?? error}; reopening ${previous}`);
      await bringUp(previous);
      await restoreRendererState(previous);
      throw error;
    }
    await restoreRendererState(target);
    return { switched: true, activeProfileId: target };
  }

  return {
    get busy() {
      return busy !== null;
    },
    switchTo(target, options) {
      if (busy) return Promise.reject(new Error("A profile switch is already in progress"));
      busy = run(target, options).finally(() => {
        busy = null;
      });
      return busy;
    },
  };
}
