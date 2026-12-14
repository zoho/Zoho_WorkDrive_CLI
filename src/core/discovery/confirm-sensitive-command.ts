import readline from 'node:readline/promises';
import { stderr, stdin } from 'node:process';
import { CliError, ExitCode } from '../errors.js';

const SENSITIVE_COMMAND_MESSAGES: Record<string, string> = {
  'files:trash': 'This command will trash the file or folder. Are you sure you want to do this?',
  'files:multi-trash': 'This command will trash the selected files or folders. Are you sure you want to do this?',
  'files:permanent-delete': 'This command will permanently delete the file or folder. Are you sure you want to do this?',
  'files:multi-permanent-delete': 'This command will permanently delete the selected files or folders. Are you sure you want to do this?',
  'teamfolders:delete': 'This command will delete the team folder. Are you sure you want to do this?',
  'teamfolders:empty-trash': 'This command will empty the team folder trash. Are you sure you want to do this?',
  'private-space:empty-trash': 'This command will empty your private folder trash. Are you sure you want to do this?',
  'versions:delete': 'This command will delete this file version. Are you sure you want to do this?',
  'sharing:delete': 'This command will remove this share. Are you sure you want to do this?',
  'links:delete': 'This command will delete this shared link. Are you sure you want to do this?',
  'groupmembers:delete': 'This command will remove this group member. Are you sure you want to do this?',
  'teamfoldermembers:delete': 'This command will remove this team folder member. Are you sure you want to do this?',
  'team-members:transfer-and-delete': 'This command will transfer ownership and delete this team member. Are you sure you want to do this?',
  'team-members:suspend': 'This command will suspend this team member. Are you sure you want to do this?',
  'collections:update:disable' : 'This command will disable the collection. Are you sure you want to do this?',
  'collections:update:enable' : 'This command will enable the collection. Are you sure you want to do this?'
};

const EXTERNAL_LINK_MESSAGES: Record<string, string> = {
  'links:create:custom-link': 'This file has a DLP warning for external sharing. This command will create a custom external link. Are you sure you want to do this?',
  'links:create:download-link': 'This file has a DLP warning for external sharing. This command will create a download link. Are you sure you want to do this?'
};

export interface ExternalLinkDlp {
  canRestrictShare: boolean;
  canRestrictDownload: boolean;
  canWarnOnShare: boolean;
}

interface ResourcePropertyResponse {
  data?: {
    attributes?: {
      dlp_info?: {
        dlp_top_level_actions?: {
          can_restrict_share?: boolean;
          can_restrict_download?: boolean;
          can_warn_on_share?: boolean;
        };
      };
    };
  };
}

export function isSensitiveCommand(commandName: string): boolean {
  return Object.prototype.hasOwnProperty.call(SENSITIVE_COMMAND_MESSAGES, commandName);
}

export function isExternalLinkCommand(commandName: string): boolean {
  return Object.prototype.hasOwnProperty.call(EXTERNAL_LINK_MESSAGES, commandName);
}

export function readExternalLinkDlp(body: unknown): ExternalLinkDlp {
  const actions = (body as ResourcePropertyResponse | null | undefined)?.data?.attributes?.dlp_info?.dlp_top_level_actions;
  return {
    canRestrictShare: actions?.can_restrict_share === true,
    canRestrictDownload: actions?.can_restrict_download === true,
    canWarnOnShare: actions?.can_warn_on_share === true
  };
}

export async function confirmExternalLink(
  commandName: string,
  dlp: ExternalLinkDlp,
  allowDownload: boolean,
  readAnswer: (prompt: string) => Promise<string> = readConfirmationLine,
  interactive: boolean = Boolean(stdin.isTTY)
): Promise<void> {
  if (dlp.canRestrictShare) {
    throw new CliError(
      'This file cannot be shared because its DLP policy restricts sharing. The request was not sent.',
      ExitCode.UsageError
    );
  }

  if (dlp.canRestrictDownload && (commandName === 'links:create:download-link' || allowDownload)) {
    throw new CliError(
      'This file cannot be shared because its DLP policy restricts download. The request was not sent.',
      ExitCode.UsageError
    );
  }

  const message = EXTERNAL_LINK_MESSAGES[commandName];
  if (dlp.canWarnOnShare && message) {
    await confirmWithMessage(message, readAnswer, interactive);
  }
}

export async function confirmSensitiveCommand(
  commandName: string,
  readAnswer: (prompt: string) => Promise<string> = readConfirmationLine,
  interactive: boolean = Boolean(stdin.isTTY)
): Promise<void> {
  const message = SENSITIVE_COMMAND_MESSAGES[commandName];
  if (!message) {
    return;
  }

  await confirmWithMessage(message, readAnswer, interactive);
}

async function confirmWithMessage(
  message: string,
  readAnswer: (prompt: string) => Promise<string>,
  interactive: boolean
): Promise<void> {
  if (!interactive) {
    throw new CliError(
      `${message} The request was not sent. Run this command in a terminal and answer yes.`,
      ExitCode.UsageError
    );
  }

  const answer = await readAnswer(`${message} Type yes or y to continue: `);
  if (!isConfirmationAccepted(answer)) {
    throw new CliError(cancellationMessage(answer), ExitCode.UsageError);
  }
}

function cancellationMessage(answer: string): string {
  if (answer.trim() === '') {
    return 'Operation cancelled. You did not enter anything. The request was not sent.';
  }

  return 'Operation cancelled based on your response. The request was not sent.';
}

export function isConfirmationAccepted(answer: string): boolean {
  const normalized = answer.trim().toLowerCase();
  return normalized === 'y' || normalized === 'yes';
}

async function readConfirmationLine(prompt: string): Promise<string> {
  const rl = readline.createInterface({ input: stdin, output: stderr });
  try {
    return await rl.question(prompt);
  } finally {
    rl.close();
  }
}
