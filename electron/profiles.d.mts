export const REGISTRY_NAME: string;
export const PROFILES_DIR_NAME: string;
export const DEFAULT_PROFILE_ID: string;

export interface StoredProfile {
  id: string;
  name: string;
  avatar?: string;
  /** normalized sign-in email, unique across profiles */
  email?: string;
  /** Supabase Auth user id this profile syncs as, unique across profiles */
  supabaseUserId?: string;
  passcodeHash?: string;
  createdAt: string;
}

export interface ProfileRegistry {
  version?: number;
  activeProfileId: string;
  /** The profile a flat, pre-profiles folder became. */
  legacyRootProfileId?: string;
  profiles: StoredProfile[];
}

export interface PublicProfile {
  id: string;
  name: string;
  avatar?: string;
  email?: string;
  synced: boolean;
  locked: boolean;
  createdAt: string;
  active: boolean;
}

type Fs = typeof import("node:fs");

export function normalizeProfileEmail(value: unknown): string;
export function isAccountUserId(value: unknown): value is string;
export function findProfileByAccount(registry: Pick<ProfileRegistry, "profiles">, userId: string): StoredProfile | null;
export function findProfileByEmail(registry: Pick<ProfileRegistry, "profiles">, email: string): StoredProfile | null;
export function isProfileId(id: unknown): id is string;
export function registryPath(root: string): string;
export function profileDir(root: string, id: string): string;
export function readRegistry(root: string, fs?: Fs): ProfileRegistry | null;
export function writeRegistry(root: string, registry: ProfileRegistry, fs?: Fs): void;
export function activeProfileDataDir(root: string, fs?: Fs): { id: string; dir: string; migratedRoot: boolean } | null;
export function rewriteProfilePaths(file: string, input: { root: string; aliases?: string[]; target: string }, fs?: Fs): boolean;
export function ensureProfiles(
  root: string,
  options?: { fs?: Fs; now?: () => string; aliases?: string[]; defaultName?: string },
): "none" | "created" | "migrated";
export const PIN_PATTERN: RegExp;
export function hashPasscode(passcode: string): string;
export function verifyPasscode(passcode: unknown, stored: unknown): boolean;
export function createUnlockLimiter(options?: { now?: () => number; freeAttempts?: number }): {
  retryAfterMs(id: string): number;
  failed(id: string): void;
  succeeded(id: string): void;
};
export function publicProfiles(registry: ProfileRegistry): PublicProfile[];
export function needsLaunchPicker(registry: ProfileRegistry): boolean;
export function findProfile(registry: Pick<ProfileRegistry, "profiles">, id: string): StoredProfile | null;
export function createProfile(
  root: string,
  input: { name: string; avatar?: string; passcode?: string; email?: string; supabaseUserId?: string },
  options?: { fs?: Fs; now?: () => string },
): StoredProfile;
export function updateProfile(
  root: string,
  id: string,
  changes: { name?: string; avatar?: string; passcode?: string; email?: string; supabaseUserId?: string },
  options?: { fs?: Fs },
): StoredProfile | null;
export function setActiveProfile(root: string, id: string, options?: { fs?: Fs }): void;
export function removeProfile(root: string, id: string, options?: { fs?: Fs }): string;
