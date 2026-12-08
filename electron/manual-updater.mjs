// The updater for builds Squirrel.Mac cannot update (see update-fallback.mjs):
// the same check / download / install verbs and state shape as the
// electron-updater coordinator, so the banner, the sidebar entry and
// Settings drive it unchanged.
//
//   installMode "dmg":    available → downloading (percent) → downloaded
//                         (dmgPath) → install opens the dmg
//   installMode "source": available → building (step) → downloaded
//                         → install restarts into the new app
import {
  downloadsPath,
  findSourceClone,
  latestRelease,
  newerDmg,
  runSourceUpdate,
  sourceUpdate,
} from "./update-fallback.mjs";

export function createManualUpdater({
  setState,
  currentVersion,
  arch,
  buildCommit,
  fetchImpl = fetch,
  git,
  runStep,
  swap,
  download,
  openPath,
  restart,
  findClone = (options) => findSourceClone(options),
  exists,
  log = () => {},
}) {
  let offer = null;
  let busy = null;

  async function check(manual = false) {
    if (busy) return;
    busy = "check";
    if (manual) setState({ status: "checking", message: "Checking GitHub…", installMode: undefined, step: undefined });
    try {
      let release = null;
      try {
        release = await latestRelease({ fetchImpl });
      } catch (error) {
        log(`release check failed: ${error.message}`);
      }
      const dmg = newerDmg(release, currentVersion, arch);
      if (dmg) {
        offer = { kind: "dmg", ...dmg };
        setState({ status: "available", version: dmg.version, installMode: "dmg", message: undefined, percent: undefined });
        return;
      }
      const dir = await findClone({ git });
      const change = dir ? await sourceUpdate({ dir, buildCommit, git }).catch((error) => {
        log(`source check failed: ${error.message}`);
        return null;
      }) : null;
      if (change) {
        offer = { kind: "source", dir, ...change };
        setState({
          status: "available",
          version: change.short,
          installMode: "source",
          message: change.subject,
          percent: undefined,
        });
        return;
      }
      offer = null;
      setState({ status: "idle", installMode: undefined, message: undefined, ...(manual ? { checkedAt: Date.now() } : {}) });
    } catch (error) {
      setState(manual ? { status: "error", message: error.message } : { status: "idle" });
    } finally {
      busy = null;
    }
  }

  async function startDownload() {
    if (busy || !offer) return;
    busy = "download";
    try {
      if (offer.kind === "dmg") {
        setState({ status: "downloading", version: offer.version, percent: undefined, message: undefined });
        const dest = downloadsPath(offer.name);
        let last = -1;
        await download({
          url: offer.url,
          dest,
          expectedSize: offer.size,
          fetchImpl,
          onProgress: (percent) => {
            const rounded = Math.floor(percent);
            if (rounded === last) return;
            last = rounded;
            setState({ status: "downloading", percent });
          },
        });
        offer = { ...offer, path: dest };
        setState({ status: "downloaded", dmgPath: dest, percent: 100, message: "Update downloaded — drag ASTER to Applications" });
        // Open it straight away: macOS mounts the dmg and shows the window.
        await openPath(dest);
        return;
      }
      await runSourceUpdate({
        dir: offer.dir,
        arch,
        run: runStep,
        swap,
        ...(exists ? { exists } : {}),
        onStep: (step) => setState({ status: "building", step: step.id, message: step.label }),
      });
      setState({ status: "downloaded", step: undefined, message: "Ready to restart" });
    } catch (error) {
      log(`update failed: ${error.stack ?? error.message}`);
      setState({ status: "error", step: undefined, message: error.message, retryable: true });
    } finally {
      busy = null;
    }
  }

  async function install() {
    if (!offer) return;
    if (offer.kind === "dmg") {
      if (offer.path) await openPath(offer.path);
      return;
    }
    setState({ status: "installing", message: "Restarting into the new ASTER…" });
    restart();
  }

  return { check, download: startDownload, install, current: () => offer };
}
