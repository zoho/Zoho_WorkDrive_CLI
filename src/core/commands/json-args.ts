import { CliError, ExitCode } from '../errors.js';

export function parseJsonObject(json: string, flag: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new CliError(`Invalid JSON for ${flag}.`, ExitCode.UsageError);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new CliError(`${flag} must be a JSON object.`, ExitCode.UsageError);
  }
  return parsed as Record<string, unknown>;
}

export function parseJsonValue(json: string, flag: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    throw new CliError(`Invalid JSON for ${flag}.`, ExitCode.UsageError);
  }
}
