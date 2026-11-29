import { isAbsolute } from 'node:path';

export class GatewayRequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "GatewayRequestError";
  }
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function requiredString(value: unknown, name: string): string {
  if (typeof value !== "string" || value.trim() === "")
    throw new Error(`${name} is required.`);
  return value;
}

export function isAbsoluteHostPath(value: string): boolean {
  return isAbsolute(value);
}

export function requiredAbsolutePath(value: unknown, name: string): string {
  const text = requiredString(value, name);
  if (!isAbsoluteHostPath(text))
    throw new Error(`${name} must be an absolute path.`);
  return text;
}
