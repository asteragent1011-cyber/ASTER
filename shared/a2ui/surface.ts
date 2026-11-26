// A2UI v1.0 surface state as ASTER stores and ships it: one transcript
// message (kind "a2ui") holds one surface, folded from the agent's
// createSurface / updateComponents / updateDataModel / deleteSurface
// messages. The server folds; the renderer reads the folded state and applies
// the same data-model pointer rules to the person's local edits.

export type A2uiJson = null | boolean | number | string | A2uiJson[] | { [key: string]: A2uiJson };

/** One catalog component, flat, referring to its children by id. */
export interface A2uiComponent {
  id: string;
  component: string;
  [property: string]: unknown;
}

/** What the person submitted from a surface; once set the surface is read-only. */
export interface A2uiResolvedAction {
  actionName: string;
  sourceComponentId?: string;
  /** The action's `event.context`, with every binding resolved. */
  context?: Record<string, unknown>;
  /** The full data model at the moment of submission. */
  dataModel: Record<string, unknown>;
  /** The action's resolved `event.userMessage`, if it had one. */
  userMessage?: string;
  resolvedAt: number;
}

export interface A2uiSurface {
  version: "1.0";
  surfaceId: string;
  catalogId: string;
  components: A2uiComponent[];
  dataModel: Record<string, unknown>;
  sendDataModel?: boolean;
  /** The agent sent deleteSurface: the card is withdrawn. */
  deleted?: boolean;
  resolvedAction?: A2uiResolvedAction;
}

/** One validated agent-to-renderer message (the subset ASTER renders). */
export type A2uiServerMessage =
  | {
    version: "1.0";
    createSurface: {
      surfaceId: string;
      catalogId?: string;
      sendDataModel?: boolean;
      components?: A2uiComponent[];
      dataModel?: Record<string, unknown>;
      metadata?: Record<string, unknown>;
    };
  }
  | { version: "1.0"; updateComponents: { surfaceId: string; components: A2uiComponent[] } }
  | { version: "1.0"; updateDataModel: { surfaceId: string; path?: string; value?: unknown } }
  | { version: "1.0"; deleteSurface: { surfaceId: string } };

export function a2uiMessageSurfaceId(message: A2uiServerMessage): string {
  if ("createSurface" in message) return message.createSurface.surfaceId;
  if ("updateComponents" in message) return message.updateComponents.surfaceId;
  if ("updateDataModel" in message) return message.updateDataModel.surfaceId;
  return message.deleteSurface.surfaceId;
}

/** Keys that would reach an object's prototype through bracket assignment. */
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export class A2uiPointerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "A2uiPointerError";
  }
}

/** RFC 6901 pointer → segments. "" and "/" both name the whole model. */
export function parsePointer(pointer: string): string[] {
  if (pointer === "" || pointer === "/") return [];
  const body = pointer.startsWith("/") ? pointer.slice(1) : pointer;
  const segments = body.split("/").map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
  for (const segment of segments) {
    if (FORBIDDEN_KEYS.has(segment)) throw new A2uiPointerError(`path segment "${segment}" is not allowed`);
  }
  return segments;
}

/** A binding's path against the template scope it is evaluated in: absolute
 * paths ignore the scope, relative ones extend it. */
export function resolveA2uiPath(path: string, scope = ""): string {
  if (path.startsWith("/")) return path;
  if (path === "" || path === ".") return scope || "/";
  const base = scope === "/" ? "" : scope;
  return `${base}/${path}`;
}

export function getAtPointer(model: unknown, pointer: string): unknown {
  let current: unknown = model;
  for (const segment of parsePointer(pointer)) {
    if (current === null || typeof current !== "object") return undefined;
    if (Array.isArray(current)) {
      if (!/^(0|[1-9]\d*)$/.test(segment)) return undefined;
      current = current[Number(segment)];
    } else {
      if (!Object.prototype.hasOwnProperty.call(current, segment)) return undefined;
      current = (current as Record<string, unknown>)[segment];
    }
  }
  return current;
}

/** Copy-on-write set. `null` deletes the key (A2UI updateDataModel rule);
 * missing intermediate objects are created; "-" appends to an array. */
export function setAtPointer(model: Record<string, unknown>, pointer: string, value: unknown): Record<string, unknown> {
  const segments = parsePointer(pointer);
  if (segments.length === 0) {
    if (value === null || value === undefined) return {};
    if (typeof value !== "object" || Array.isArray(value)) {
      throw new A2uiPointerError("the root data model must be an object");
    }
    return clonePlain(value) as Record<string, unknown>;
  }
  const write = (node: unknown, index: number): unknown => {
    const segment = segments[index]!;
    const last = index === segments.length - 1;
    if (Array.isArray(node)) {
      const copy = node.slice();
      const at = segment === "-" ? copy.length : /^(0|[1-9]\d*)$/.test(segment) ? Number(segment) : NaN;
      if (!Number.isInteger(at) || at > copy.length) throw new A2uiPointerError(`array index "${segment}" is out of range`);
      if (last) {
        if (value === null) copy.splice(at, 1);
        else copy[at] = clonePlain(value);
      } else {
        copy[at] = write(copy[at], index + 1);
      }
      return copy;
    }
    const base = node !== null && typeof node === "object" ? (node as Record<string, unknown>) : {};
    const copy: Record<string, unknown> = { ...base };
    if (last) {
      if (value === null) delete copy[segment];
      else copy[segment] = clonePlain(value);
    } else {
      copy[segment] = write(Object.prototype.hasOwnProperty.call(base, segment) ? base[segment] : undefined, index + 1);
    }
    return copy;
  };
  return write(model, 0) as Record<string, unknown>;
}

/** A JSON-only deep copy that also drops prototype-reaching keys, so data the
 * agent wrote can be spread and assigned without touching Object.prototype. */
export function clonePlain(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(clonePlain);
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    out[key] = clonePlain(child);
  }
  return out;
}

export function newA2uiSurface(create: Extract<A2uiServerMessage, { createSurface: unknown }>["createSurface"], catalogId: string): A2uiSurface {
  return {
    version: "1.0",
    surfaceId: create.surfaceId,
    catalogId,
    components: (create.components ?? []).map((component) => clonePlain(component) as A2uiComponent),
    dataModel: create.dataModel ? (clonePlain(create.dataModel) as Record<string, unknown>) : {},
    ...(create.sendDataModel ? { sendDataModel: true } : {}),
  };
}

/** updateComponents: components replace the ones with the same id, new ids
 * are added. Order is kept so the transcript row diffs stay readable. */
export function upsertA2uiComponents(surface: A2uiSurface, components: A2uiComponent[]): A2uiSurface {
  const next = surface.components.slice();
  for (const component of components) {
    const copy = clonePlain(component) as A2uiComponent;
    const at = next.findIndex((existing) => existing.id === component.id);
    if (at === -1) next.push(copy);
    else next[at] = copy;
  }
  return { ...surface, components: next };
}

export function updateA2uiDataModel(surface: A2uiSurface, path: string | undefined, value: unknown): A2uiSurface {
  return { ...surface, dataModel: setAtPointer(surface.dataModel, path ?? "/", value === undefined ? null : value) };
}

/** Fold messages into surfaces, in order. `existing` supplies the stored state
 * of a surface the messages update but do not create. */
export function foldA2uiMessages(
  messages: A2uiServerMessage[],
  existing: (surfaceId: string) => A2uiSurface | undefined,
  defaultCatalogId: string,
): Map<string, A2uiSurface> {
  const touched = new Map<string, A2uiSurface>();
  const current = (surfaceId: string) => touched.get(surfaceId) ?? existing(surfaceId);
  for (const message of messages) {
    if ("createSurface" in message) {
      touched.set(message.createSurface.surfaceId, newA2uiSurface(message.createSurface, message.createSurface.catalogId ?? defaultCatalogId));
      continue;
    }
    const surfaceId = a2uiMessageSurfaceId(message);
    const surface = current(surfaceId);
    if (!surface) continue;
    if ("updateComponents" in message) touched.set(surfaceId, upsertA2uiComponents(surface, message.updateComponents.components));
    else if ("updateDataModel" in message) touched.set(surfaceId, updateA2uiDataModel(surface, message.updateDataModel.path, message.updateDataModel.value));
    else touched.set(surfaceId, { ...surface, deleted: true });
  }
  return touched;
}

/** A plain-text account of a surface for exports, search and models that only
 * read transcripts: its visible literal strings, in component order. */
export function a2uiSurfaceSummary(surface: A2uiSurface): string {
  const words: string[] = [];
  for (const component of surface.components) {
    for (const key of ["text", "label"]) {
      const value = component[key];
      if (typeof value === "string" && value.trim()) words.push(value.trim());
    }
  }
  return words.join(" · ").slice(0, 400);
}

/** The `text` an a2ui message carries for readers that do not draw cards:
 * the phone apps (which show a message of an unknown kind by its text),
 * transcript exports and room context. Never shown on the desktop. */
export function a2uiFallbackText(surface: A2uiSurface): string {
  if (surface.deleted) return "Interactive card withdrawn.";
  const summary = a2uiSurfaceSummary(surface);
  const head = summary ? `Interactive card — ${summary}.` : "Interactive card.";
  return surface.resolvedAction
    ? `${head} Submitted: ${surface.resolvedAction.actionName}.`
    : `${head} Open it in ASTER on your computer to answer.`;
}
