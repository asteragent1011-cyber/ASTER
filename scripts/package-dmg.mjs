// Build a shareable macOS .dmg for THIS Mac's architecture and prove nothing
// personal rode along.
//
//   pnpm package:dmg            # host arch (arm64 on Apple silicon)
//   pnpm package:dmg --arch x64
//
// Unlike `pnpm package:mac` (the release build: arm64 + x64, dmg + zip into
// release/), this is the local one-arch build: it stages only this arch's
// CUA tree, builds an arm64-only speech helper on Apple silicon (Command Line
// Tools 27 ships no x86_64 Swift compatibility libraries), and writes
// release-next/ASTER-<version>-<arch>.dmg. Afterwards it audits the packaged
// app: no .env, Supabase config, credentials, profile registry or
// ~/.aster data may be inside, and the asar is checked file by file.
import { execFileSync } from "node:child_process";
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
export const OUTPUT_DIR = "release-next";

/** File names that must never ship: local secrets and per-person data. */
const FORBIDDEN_NAMES = [
  /^\.env(\..+)?$/,
  /^supabase\.json$/,
  /^credentials\.bin$/,
  /^profiles\.json$/,
  /^bots\.json$/,
  /^groups\.json$/,
  /^messages\.db(-wal|-shm)?$/,
  /^retell-bridge\.json$/,
  /^mcp-oauth\.json$/,
];
/** Folder names that only exist in someone's data directory. */
const FORBIDDEN_DIRS = [/^\.aster$/, /^\.openmausbot$/, /^engine-homes$/];

export function parseArgs(argv, { arch = process.arch } = {}) {
  let chosen = arch;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--arch") chosen = argv[++i];
    else if (argv[i].startsWith("--arch=")) chosen = argv[i].slice("--arch=".length);
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  if (chosen !== "arm64" && chosen !== "x64") throw new Error(`--arch must be arm64 or x64, got ${JSON.stringify(chosen)}`);
  return { arch: chosen };
}

/** The environment for a one-arch local build. */
export function buildEnv(arch, base = process.env) {
  const env = { ...base, OPENMAUSBOT_CUA_ARCHES: arch, OPENMAUSBOT_CUA_ARCHES_PARTIAL: "1" };
  if (arch === "arm64") env.ASTER_SPEECH_HELPER_ARCHS = "arm64";
  return env;
}

/** Whether this Mac can sign for distribution. Without a Developer ID the
 * app must still be sealed: a bundle with only Electron's linker signature
 * reads as "damaged" once downloaded, while an ad-hoc sealed one gets the
 * ordinary "unverified developer" prompt that Open Anyway clears. */
export function hasDeveloperId(identities) {
  return /"Developer ID Application:/.test(identities);
}

export function builderArgs(arch, { developerId, commit = null }) {
  const args = ["exec", "electron-builder", "--mac", "dmg", `--${arch}`, "--publish", "never", `-c.directories.output=${OUTPUT_DIR}`];
  // The in-app updater compares this with origin/main to tell whether a
  // build from the local clone would bring anything new.
  if (commit) args.push(`-c.extraMetadata.asterBuildCommit=${commit}`);
  if (!developerId) args.push("-c.mac.identity=-", "-c.dmg.sign=false");
  return args;
}

function headCommit() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
}

function codesigningIdentities() {
  try {
    return execFileSync("security", ["find-identity", "-v", "-p", "codesigning"], { encoding: "utf8" });
  } catch {
    return "";
  }
}

export function dmgPath(version, arch, base = root) {
  return join(base, OUTPUT_DIR, `ASTER-${version}-${arch}.dmg`);
}

export function appPath(arch, base = root) {
  return join(base, OUTPUT_DIR, arch === "arm64" ? "mac-arm64" : "mac", "ASTER.app");
}

/** Names that would leak secrets or personal data, as paths relative to the
 * scanned root. `paths` uses "/" separators. */
export function forbiddenPaths(paths) {
  const hits = [];
  for (const path of paths) {
    const parts = path.split("/").filter(Boolean);
    const name = parts.at(-1) ?? "";
    if (FORBIDDEN_NAMES.some((pattern) => pattern.test(name))) hits.push(path);
    else if (parts.slice(0, -1).some((part) => FORBIDDEN_DIRS.some((pattern) => pattern.test(part)))) hits.push(path);
    else if (FORBIDDEN_DIRS.some((pattern) => pattern.test(name))) hits.push(path);
  }
  return hits;
}

/** Every file path inside an asar archive, read from its JSON header
 * (uint32 pickle size, uint32 header size, uint32 payload size, uint32
 * string length, then the JSON). No dependency on @electron/asar. */
export function asarFiles(file) {
  const fd = openSync(file, "r");
  try {
    const head = Buffer.alloc(16);
    readSync(fd, head, 0, 16, 0);
    const length = head.readUInt32LE(12);
    const json = Buffer.alloc(length);
    readSync(fd, json, 0, length, 16);
    return listAsarEntries(JSON.parse(json.toString("utf8")));
  } finally {
    closeSync(fd);
  }
}

export function listAsarEntries(header, prefix = "") {
  const out = [];
  for (const [name, entry] of Object.entries(header.files ?? {})) {
    const path = prefix ? `${prefix}/${name}` : name;
    if (entry && typeof entry === "object" && "files" in entry) out.push(`${path}/`, ...listAsarEntries(entry, path));
    else out.push(path);
  }
  return out;
}

function walk(directory, base = directory) {
  const out = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name);
    const path = relative(base, full).split(sep).join("/");
    if (entry.isDirectory()) out.push(`${path}/`, ...walk(full, base));
    else out.push(path);
  }
  return out;
}

/** Audit a built ASTER.app. Returns the offending paths (empty = clean). */
export function auditApp(app) {
  const files = walk(app);
  const hits = forbiddenPaths(files.map((path) => path.replace(/\/$/, "")));
  for (const path of files) {
    if (!path.endsWith(".asar")) continue;
    const inside = asarFiles(join(app, path)).map((entry) => entry.replace(/\/$/, ""));
    hits.push(...forbiddenPaths(inside).map((entry) => `${path}:${entry}`));
  }
  return [...new Set(hits)];
}

/** The whole bundle must carry a valid signature covering its resources, or
 * Gatekeeper calls the download damaged. */
function verifySeal(app) {
  execFileSync("codesign", ["--verify", "--deep", "--strict", app], { stdio: "inherit" });
}

function run(command, args, env) {
  console.log(`\n$ ${command} ${args.join(" ")}`);
  execFileSync(command, args, { cwd: root, env, stdio: "inherit" });
}

export function main(argv = process.argv.slice(2)) {
  if (process.platform !== "darwin") throw new Error("package:dmg builds a macOS disk image and must run on a Mac");
  const { arch } = parseArgs(argv);
  const env = buildEnv(arch);
  const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;

  run("pnpm", ["package:prepare"], env);
  run("pnpm", ["build:speech"], env);
  run("pnpm", ["build:dictation"], env);
  run("pnpm", ["build:cua"], env);
  const developerId = hasDeveloperId(codesigningIdentities());
  if (!developerId) console.log("\nNo Developer ID certificate: sealing the app with an ad-hoc signature (friends use Open Anyway).");
  run("pnpm", builderArgs(arch, { developerId, commit: headCommit() }), env);

  const app = appPath(arch);
  const dmg = dmgPath(version, arch);
  if (!existsSync(app)) throw new Error(`electron-builder finished but ${app} is missing`);
  if (!existsSync(dmg)) throw new Error(`electron-builder finished but ${dmg} is missing`);
  verifySeal(app);
  const leaks = auditApp(app);
  if (leaks.length) throw new Error(`refusing to ship: personal or secret files inside ASTER.app:\n  ${leaks.join("\n  ")}`);
  const megabytes = (statSync(dmg).size / 1024 / 1024).toFixed(0);
  console.log(`\nASTER ${version} (${arch}) → ${dmg} (${megabytes} MB); contents audit clean`);
  return dmg;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
