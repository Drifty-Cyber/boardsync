import "server-only";
import { isIP } from "node:net";
import { invalid } from "./http";

/**
 * Request validation. Every body is treated as hostile: only the fields named
 * here are read, and wrong types never reach SQL. Lengths count characters, the
 * same way Postgres counts varchar.
 */
type Rule<T> = (value: unknown, field: string) => { value: T } | { error: string };

const chars = (s: string) => [...s].length;
const missing = (v: unknown) => v === undefined || v === null || v === "";

export function string({ max, trim = true }: { max: number; trim?: boolean }): Rule<string> {
  return (raw, field) => {
    const value = typeof raw === "string" && trim ? raw.trim() : raw;
    if (missing(value)) return { error: `The ${label(field)} field is required.` };
    if (typeof value !== "string") return { error: `The ${label(field)} field must be a string.` };
    // Postgres text cannot hold NUL, and lone surrogates are not valid UTF-8.
    if (value.includes("\u0000") || !value.isWellFormed()) return { error: `The ${label(field)} field contains invalid characters.` };
    if (chars(value) > max) return { error: `The ${label(field)} field must not be greater than ${max} characters.` };
    return { value };
  };
}

export const email: Rule<string> = (raw, field) => {
  const result = string({ max: 254 })(raw, field);
  if ("error" in result) return result;
  const value = result.value.toLowerCase();
  return isEmail(value) ? { value } : { error: `The ${label(field)} field must be a valid email address.` };
};

function isEmail(value: string): boolean {
  const at = value.lastIndexOf("@");
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  return (
    at > 0 &&
    local.length <= 64 &&
    /^[^\s@"(),:;<>[\\\]\u0000-\u001f]+$/u.test(local) &&
    !local.startsWith(".") && !local.endsWith(".") && !local.includes("..") &&
    /^(?!-)[\p{L}\p{N}-]+(?<!-)(\.(?!-)[\p{L}\p{N}-]+(?<!-))*$/u.test(domain) &&
    !isIP(domain)
  );
}

export function oneOf<const T extends string>(...allowed: T[]): Rule<T> {
  return (raw, field) => {
    if (missing(raw)) return { error: `The ${label(field)} field is required.` };
    return allowed.includes(raw as T) ? { value: raw as T } : { error: `The selected ${label(field)} is invalid.` };
  };
}

export const boolean: Rule<boolean> = (raw, field) => {
  if (raw === true || raw === 1 || raw === "1") return { value: true };
  if (raw === false || raw === 0 || raw === "0") return { value: false };
  return { error: `The ${label(field)} field must be true or false.` };
};

/** The rule applies only when the field was sent at all. */
export function optional<T>(rule: Rule<T>): Rule<T | undefined> {
  return (raw, field) => (raw === undefined ? { value: undefined } : rule(raw, field));
}

type Shape = Record<string, Rule<unknown>>;
type Output<S extends Shape> = { [K in keyof S]: S[K] extends Rule<infer T> ? T : never };

/** Runs every rule and reports all failures together, or returns the clean values. */
export function validate<S extends Shape>(input: unknown, shape: S): Output<S> {
  const source = typeof input === "object" && input !== null && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const values: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  for (const [field, rule] of Object.entries(shape)) {
    const result = rule(Object.hasOwn(source, field) ? source[field] : undefined, field);
    if ("error" in result) errors[field] = result.error;
    else values[field] = result.value;
  }
  if (Object.keys(errors).length > 0) throw invalid(errors);
  return values as Output<S>;
}

const label = (field: string) => field.replaceAll("_", " ");
