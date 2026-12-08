// Which desktop OS the page runs on, for copy and shortcuts that differ
// (this Mac vs this PC, Option + Command vs Alt + Ctrl). The desktop bridge
// knows for sure; a browser falls back to its user agent.
export type HostPlatform = "darwin" | "win32" | "linux";

export function hostPlatform(
  bridge: string | undefined = typeof window === "undefined" ? undefined : window.ogb?.platform,
  userAgent: string = typeof navigator === "undefined" ? "" : navigator.userAgent,
): HostPlatform {
  if (bridge === "darwin" || bridge === "win32" || bridge === "linux") return bridge;
  if (userAgent.includes("Mac")) return "darwin";
  if (userAgent.includes("Win")) return "win32";
  return "linux";
}
