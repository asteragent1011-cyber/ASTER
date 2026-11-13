export const ACCOUNTS_URL_ENV: string;
export function profileSignInURL(environment?: Record<string, string | undefined>): string;
export function signInErrorMessage(error: unknown): string;
export interface ProfileEmailSignIn {
  enabled(): boolean;
  start(email: string): Promise<{ email: string }>;
  findOrCreate(email: string, code: string): Promise<{ profileId: string; name: string; email: string; created: boolean; locked: boolean }>;
  link(profileId: string, email: string, code: string): Promise<{ profileId: string; email: string }>;
  hasGrant(profileId: string): boolean;
  consumeGrant(profileId: string): boolean;
}
export function createProfileEmailSignIn(options: {
  root: string;
  baseURL?: string;
  client?: unknown;
  fetchImpl?: typeof fetch;
  now?: () => number;
}): ProfileEmailSignIn;
