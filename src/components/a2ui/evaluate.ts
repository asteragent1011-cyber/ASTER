// Evaluation of A2UI v1.0 dynamic values for the renderer: data bindings,
// template scopes and the Basic Catalog's renderer-side functions. Pure and
// data-only — agent strings are interpolated as text, never executed. The
// regex dialect check and the formatString parser are the official ones
// (vendored in shared/a2ui/vendor).
import { getAtPointer, resolveA2uiPath } from "../../../shared/a2ui/surface";
import { analyzeRegex, countCodePoints, MAX_REGEX_VALUE_CODE_POINTS } from "../../../shared/a2ui/vendor/regex_subset";
import { ExpressionParser, type DynamicValue as ParsedPart } from "../../../shared/a2ui/vendor/expression_parser";

export interface EvalContext {
  model: Record<string, unknown>;
  /** Absolute data path of the template item being drawn ("" outside templates). */
  scope: string;
  /** 0-based template index (for @index). */
  index?: number;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export const isBinding = (value: unknown): value is { "@path": string } => isObject(value) && typeof value["@path"] === "string";
export const isCall = (value: unknown): value is { "@call": string; args?: Record<string, unknown> } =>
  isObject(value) && typeof value["@call"] === "string";

export function absolutePath(path: string, ctx: EvalContext): string {
  return resolveA2uiPath(path, ctx.scope);
}

export function resolveValue(value: unknown, ctx: EvalContext, depth = 0): unknown {
  if (depth > 32) return undefined;
  if (isBinding(value)) {
    try {
      return getAtPointer(ctx.model, absolutePath(value["@path"], ctx));
    } catch {
      return undefined;
    }
  }
  if (isCall(value)) {
    try {
      return callFunction(value["@call"], value.args ?? {}, ctx, depth + 1);
    } catch {
      return undefined;
    }
  }
  return value;
}

export function resolveString(value: unknown, ctx: EvalContext): string {
  return stringify(resolveValue(value, ctx));
}

export function stringify(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (isObject(value) && typeof value.valid === "boolean") return String(value.valid);
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

/** DynamicBoolean coercion: booleans as-is, validation results by `valid`. */
export function truthy(value: unknown): boolean {
  if (isObject(value) && typeof value.valid === "boolean") return value.valid;
  return value === true;
}

export function resolveBoolean(value: unknown, ctx: EvalContext): boolean {
  return truthy(resolveValue(value, ctx));
}

export function resolveNumber(value: unknown, ctx: EvalContext): number | undefined {
  const resolved = resolveValue(value, ctx);
  const number = typeof resolved === "number" ? resolved : typeof resolved === "string" && resolved.trim() ? Number(resolved) : NaN;
  return Number.isFinite(number) ? number : undefined;
}

export function resolveStringList(value: unknown, ctx: EvalContext): string[] {
  const resolved = resolveValue(value, ctx);
  return Array.isArray(resolved) ? resolved.filter((item): item is string => typeof item === "string") : [];
}

/** event.context: every entry resolved against the current data model. */
export function resolveContext(context: unknown, ctx: EvalContext): Record<string, unknown> {
  if (!isObject(context)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(context)) out[key] = resolveValue(value, ctx);
  return out;
}

/** The messages of every failing @checks rule (empty when all pass). */
export function failingChecks(checks: unknown, ctx: EvalContext): string[] {
  if (!Array.isArray(checks)) return [];
  const failed: string[] = [];
  for (const rule of checks) {
    if (!isObject(rule)) continue;
    if (!resolveBoolean(rule.condition, ctx)) failed.push(typeof rule.message === "string" && rule.message ? rule.message : "Invalid value");
  }
  return failed;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const regexCache = new Map<string, RegExp | null>();

function compiledRegex(pattern: string): RegExp | null {
  if (regexCache.has(pattern)) return regexCache.get(pattern)!;
  let compiled: RegExp | null = null;
  if (analyzeRegex(pattern).ok) {
    try {
      compiled = new RegExp(pattern, "u");
    } catch {
      compiled = null;
    }
  }
  if (regexCache.size > 200) regexCache.clear();
  regexCache.set(pattern, compiled);
  return compiled;
}

function callFunction(name: string, rawArgs: Record<string, unknown>, ctx: EvalContext, depth: number): unknown {
  const arg = (key: string) => resolveValue(rawArgs[key], ctx, depth);
  const num = (key: string) => {
    const value = arg(key);
    const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
    return Number.isFinite(number) ? number : undefined;
  };
  switch (name) {
    case "required": {
      const value = arg("value");
      return value !== null && value !== undefined && value !== "" && !(Array.isArray(value) && value.length === 0);
    }
    case "regex": {
      const value = stringify(arg("value"));
      if (countCodePoints(value) > MAX_REGEX_VALUE_CODE_POINTS) return false;
      const pattern = typeof rawArgs.pattern === "string" ? compiledRegex(rawArgs.pattern) : null;
      return pattern ? pattern.test(value) : false;
    }
    case "length": {
      const length = countCodePoints(stringify(arg("value")));
      const min = num("min");
      const max = num("max");
      return (min === undefined || length >= min) && (max === undefined || length <= max);
    }
    case "numeric": {
      const value = num("value");
      if (value === undefined) return false;
      const min = num("min");
      const max = num("max");
      return (min === undefined || value >= min) && (max === undefined || value <= max);
    }
    case "email":
      return EMAIL.test(stringify(arg("value")));
    case "formatString":
      return formatTemplate(stringify(arg("value")), ctx, depth);
    case "formatNumber": {
      const value = num("value");
      if (value === undefined) return "";
      const decimals = num("decimals");
      const grouping = rawArgs.grouping === undefined ? true : truthy(arg("grouping"));
      return new Intl.NumberFormat(undefined, {
        ...(decimals !== undefined ? { minimumFractionDigits: clampDigits(decimals), maximumFractionDigits: clampDigits(decimals) } : {}),
        useGrouping: grouping,
      }).format(value);
    }
    case "formatCurrency": {
      const value = num("value");
      if (value === undefined) return "";
      const decimals = num("decimals");
      const grouping = rawArgs.grouping === undefined ? true : truthy(arg("grouping"));
      try {
        return new Intl.NumberFormat(undefined, {
          style: "currency",
          currency: stringify(arg("currency")),
          ...(decimals !== undefined ? { minimumFractionDigits: clampDigits(decimals), maximumFractionDigits: clampDigits(decimals) } : {}),
          useGrouping: grouping,
        }).format(value);
      } catch {
        return String(value);
      }
    }
    case "formatDate":
      return formatDate(arg("value"), stringify(arg("format")));
    case "pluralize": {
      const value = num("value") ?? 0;
      const category = new Intl.PluralRules().select(value);
      return stringify(category in rawArgs ? arg(category) : arg("other"));
    }
    case "and": {
      const values = Array.isArray(rawArgs.values) ? rawArgs.values : [];
      return values.every((value) => truthy(resolveValue(value, ctx, depth)));
    }
    case "or": {
      const values = Array.isArray(rawArgs.values) ? rawArgs.values : [];
      return values.some((value) => truthy(resolveValue(value, ctx, depth)));
    }
    case "not":
      return !truthy(arg("value"));
    case "@index":
      return (ctx.index ?? 0) + (num("offset") ?? 0);
    default:
      // openUrl only runs from a Button press (see the renderer); anything
      // else is not in the catalog and has no value.
      return undefined;
  }
}

const clampDigits = (value: number) => Math.min(20, Math.max(0, Math.trunc(value)));

/** formatString: `${…}` interpolation of data paths and catalog functions. */
export function formatTemplate(template: string, ctx: EvalContext, depth = 0): string {
  let parts: ParsedPart[];
  try {
    parts = new ExpressionParser().parse(template);
  } catch {
    return template;
  }
  return parts.map((part) => stringify(evaluateParsed(part, ctx, depth))).join("");
}

function evaluateParsed(part: unknown, ctx: EvalContext, depth: number): unknown {
  if (depth > 32) return undefined;
  if (!isObject(part)) return part;
  if (typeof part.path === "string") return resolveValue({ "@path": part.path }, ctx, depth + 1);
  if (typeof part.call === "string") {
    const args: Record<string, unknown> = {};
    if (isObject(part.args)) {
      for (const [key, value] of Object.entries(part.args)) {
        // Parsed arguments are literals, {path} or a nested {call}: paths
        // become protocol bindings, nested calls are evaluated to their value.
        args[key] = isObject(value) && typeof value.path === "string"
          ? { "@path": value.path }
          : isObject(value) && typeof value.call === "string"
            ? evaluateParsed(value, ctx, depth + 1)
            : value;
      }
    }
    try {
      return callFunction(part.call, args, ctx, depth + 1);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

const MONTHS_LONG = (date: Date) => date.toLocaleString(undefined, { month: "long" });
const MONTHS_SHORT = (date: Date) => date.toLocaleString(undefined, { month: "short" });
const DAY_LONG = (date: Date) => date.toLocaleString(undefined, { weekday: "long" });
const DAY_SHORT = (date: Date) => date.toLocaleString(undefined, { weekday: "short" });
const pad = (value: number, width = 2) => String(value).padStart(width, "0");

export function parseDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === "number") return Number.isFinite(value) ? new Date(value) : null;
  if (typeof value !== "string" || !value.trim()) return null;
  const text = value.trim();
  // A bare date is a calendar day, not UTC midnight.
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (day) return new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]));
  const time = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(text);
  if (time) {
    const date = new Date();
    date.setHours(Number(time[1]), Number(time[2]), Number(time[3] ?? 0), 0);
    return date;
  }
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** A Unicode TR35 subset: yyyy yy MMMM MMM MM M dd d EEEE E HH H hh h mm ss a and 'quoted' text. */
export function formatDate(value: unknown, pattern: string): string {
  const date = parseDate(value);
  if (!date) return "";
  if (!pattern) return date.toLocaleString();
  const tokens = /'([^']*)'|y{4}|y{2}|M{4}|M{3}|M{2}|M|d{2}|d|E{4}|E{1,3}|H{2}|H|h{2}|h|m{2}|s{2}|a/g;
  return pattern.replace(tokens, (token, quoted?: string) => {
    if (quoted !== undefined) return quoted === "" ? "'" : quoted;
    const hours12 = date.getHours() % 12 || 12;
    switch (token) {
      case "yyyy": return String(date.getFullYear());
      case "yy": return pad(date.getFullYear() % 100);
      case "MMMM": return MONTHS_LONG(date);
      case "MMM": return MONTHS_SHORT(date);
      case "MM": return pad(date.getMonth() + 1);
      case "M": return String(date.getMonth() + 1);
      case "dd": return pad(date.getDate());
      case "d": return String(date.getDate());
      case "EEEE": return DAY_LONG(date);
      case "HH": return pad(date.getHours());
      case "H": return String(date.getHours());
      case "hh": return pad(hours12);
      case "h": return String(hours12);
      case "mm": return pad(date.getMinutes());
      case "ss": return pad(date.getSeconds());
      case "a": return date.getHours() < 12 ? "AM" : "PM";
      default: return token.startsWith("E") ? DAY_SHORT(date) : token;
    }
  });
}

/** Only absolute http(s) URLs may be opened, and only from a press. */
export function safeOpenUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}
