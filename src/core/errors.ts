export enum ExitCode {
  Success = 0,
  UsageError = 2,
  AuthError = 3,
  ApiError = 4,
  NetworkError = 5
}

export class CliError extends Error {
  public readonly exitCode: ExitCode;
  public readonly details?: unknown;

  constructor(message: string, exitCode: ExitCode, details?: unknown) {
    super(message);
    this.name = 'CliError';
    this.exitCode = exitCode;
    this.details = details;
  }
}

interface CommanderLikeError extends Error {
  code?: string;
  exitCode?: number;
}

export function toCliError(error: unknown): CliError {
  if (error instanceof CliError) {
    return error;
  }

  if (error instanceof Error) {
    const commanderError = error as CommanderLikeError;
    if (commanderError.code?.startsWith('commander.')) {
      return new CliError(error.message, ExitCode.UsageError, error);
    }

    return new CliError(error.message, ExitCode.ApiError, error);
  }

  return new CliError('Unknown failure', ExitCode.ApiError, error);
}
