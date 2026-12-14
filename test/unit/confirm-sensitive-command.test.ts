import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  question: vi.fn<(prompt: string) => Promise<string>>(async () => 'yes'),
  close: vi.fn(),
  createInterface: vi.fn()
}));

vi.mock('node:readline/promises', () => ({
  default: { createInterface: mocks.createInterface }
}));

import { CliError } from '../../src/core/errors.js';
import {
  confirmExternalLink,
  confirmSensitiveCommand,
  isConfirmationAccepted,
  isSensitiveCommand,
  readExternalLinkDlp
} from '../../src/core/discovery/confirm-sensitive-command.js';

const SENSITIVE_COMMANDS = [
  'files:trash',
  'files:multi-trash',
  'files:permanent-delete',
  'files:multi-permanent-delete',
  'teamfolders:delete',
  'teamfolders:empty-trash',
  'private-space:empty-trash',
  'versions:delete',
  'sharing:delete',
  'links:delete',
  'groupmembers:delete',
  'teamfoldermembers:delete',
  'team-members:transfer-and-delete',
  'team-members:suspend'
];

describe('sensitive command confirmation', () => {
  it('covers the sensitive command list', () => {
    for (const commandName of SENSITIVE_COMMANDS) {
      expect(isSensitiveCommand(commandName)).toBe(true);
    }

    expect(isSensitiveCommand('files:get')).toBe(false);
    expect(isSensitiveCommand('files:restore')).toBe(false);
    expect(isSensitiveCommand('links:create:custom-link')).toBe(false);
  });

  it('reads DLP actions from a file property payload', () => {
    expect(readExternalLinkDlp({
      data: {
        attributes: {
          dlp_info: {
            dlp_top_level_actions: {
              can_restrict_share: false,
              can_restrict_download: true,
              can_warn_on_share: true
            }
          }
        }
      }
    })).toEqual({
      canRestrictShare: false,
      canRestrictDownload: true,
      canWarnOnShare: true
    });
  });

  it('asks for external links only when DLP warns, and blocks restricted files', async () => {
    const readAnswer = vi.fn(async () => 'y');
    const clear = { canRestrictShare: false, canRestrictDownload: false, canWarnOnShare: false };

    await confirmExternalLink('links:create:custom-link', clear, true, readAnswer, true);
    expect(readAnswer).not.toHaveBeenCalled();

    await confirmExternalLink('links:create:custom-link', {
      ...clear,
      canWarnOnShare: true
    }, false, readAnswer, true);
    expect(readAnswer).toHaveBeenCalledWith(expect.stringContaining('DLP warning'));

    await expect(confirmExternalLink('links:create:download-link', {
      ...clear,
      canRestrictShare: true
    }, false, readAnswer, true)).rejects.toThrow('restricts sharing');

    await expect(confirmExternalLink('links:create:download-link', {
      ...clear,
      canRestrictDownload: true
    }, false, readAnswer, true)).rejects.toThrow('restricts download');

    const warned = vi.fn(async () => 'no');
    await expect(confirmExternalLink('links:create:custom-link', {
      ...clear,
      canWarnOnShare: true
    }, false, warned, true)).rejects.toThrow('Operation cancelled based on your response. The request was not sent.');
  });

  it('accepts only y and yes', () => {
    for (const answer of ['y', 'Y', 'yes', 'YES', '  yes  ']) {
      expect(isConfirmationAccepted(answer)).toBe(true);
    }

    for (const answer of ['n', 'no', 'No', 'maybe', '', 'yes please', 'true']) {
      expect(isConfirmationAccepted(answer)).toBe(false);
    }
  });

  it('does not prompt for an ordinary command', async () => {
    const readAnswer = vi.fn(async () => 'no');

    await confirmSensitiveCommand('files:get', readAnswer, true);

    expect(readAnswer).not.toHaveBeenCalled();
  });

  it('sends no request unless the interactive answer is y or yes', async () => {
    const accepted = vi.fn(async () => 'y');
    await confirmSensitiveCommand('files:trash', accepted, true);
    expect(accepted).toHaveBeenCalledWith(expect.stringContaining('trash the file or folder'));

    const declined = vi.fn(async () => 'no');
    await expect(confirmSensitiveCommand('versions:delete', declined, true)).rejects.toBeInstanceOf(CliError);
    await expect(confirmSensitiveCommand('versions:delete', declined, true)).rejects.toThrow(
      'Operation cancelled based on your response. The request was not sent.'
    );

    const blank = vi.fn(async () => '   ');
    await expect(confirmSensitiveCommand('versions:delete', blank, true)).rejects.toThrow(
      'Operation cancelled. You did not enter anything. The request was not sent.'
    );
  });

  it('blocks a non-interactive run before any request is sent', async () => {
    const readAnswer = vi.fn(async () => 'yes');

    await expect(confirmSensitiveCommand('links:delete', readAnswer, false)).rejects.toThrow(
      'The request was not sent'
    );
    expect(readAnswer).not.toHaveBeenCalled();
  });

  it('blocks custom links on download-restricted files when download is allowed', async () => {
    await expect(
      confirmExternalLink('links:create:custom-link', { canRestrictShare: false, canRestrictDownload: true, canWarnOnShare: false }, true)
    ).rejects.toThrow(/restricts download/);
  });
});

describe('default readline confirmation prompt', () => {
  beforeEach(() => {
    mocks.question.mockReset();
    mocks.close.mockReset();
    mocks.createInterface.mockReset();
    mocks.createInterface.mockReturnValue({ question: mocks.question, close: mocks.close });
  });

  it('prompts through readline and closes the interface when the answer is accepted', async () => {
    mocks.question.mockResolvedValue('yes');
    await expect(confirmSensitiveCommand('files:trash', undefined, true)).resolves.toBeUndefined();
    expect(mocks.question).toHaveBeenCalledWith(expect.stringContaining('Type yes or y to continue: '));
    expect(mocks.close).toHaveBeenCalledTimes(1);
  });

  it('closes the interface even when the prompt fails', async () => {
    mocks.question.mockRejectedValue(new Error('boom'));
    await expect(confirmSensitiveCommand('files:trash', undefined, true)).rejects.toThrow('boom');
    expect(mocks.close).toHaveBeenCalledTimes(1);
  });

  it('uses the default prompt for external link warnings', async () => {
    mocks.question.mockResolvedValue('y');
    await expect(
      confirmExternalLink('links:create:custom-link', { canRestrictShare: false, canRestrictDownload: false, canWarnOnShare: true }, false, undefined, true)
    ).resolves.toBeUndefined();
    expect(mocks.question).toHaveBeenCalledTimes(1);
  });
});
