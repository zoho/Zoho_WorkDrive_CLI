import { Command, Help } from 'commander';
import * as auth from '../core/commands/auth.js';
import { specsUpdateCommand } from '../core/commands/specs.js';
import { registerGeneratedCommands } from '../core/discovery/register-generated-commands.js';
import { ExitCode, toCliError } from '../core/errors.js';
import { safeJsonStringify, writeError } from '../core/output/formatter.js';
import { createEnvironment } from '../core/session.js';
import { type RuntimeOptions } from '../types/models.js';
import packageJson from '../../package.json' with { type: 'json' };


export function buildProgram(): Command {
  const program = new Command();
  program.configureHelp({
    formatHelp: (cmd, helper) => formatRootAwareHelp(cmd as Command, helper as Help)
  });

  program
    .name('workdrive')
    .description('Zoho WorkDrive CLI for Node.js')
    .version(packageJson.version)
    .option('--profile <name>', 'Profile name to use')
    .option('--compact', 'Output compact machine-readable JSON')
    .option('--json', 'Deprecated alias for --compact')
    .option('--raw', 'Output the exact raw WorkDrive API payload (overrides --compact)')
    .option('--verbose', 'Enable verbose logs')
    .option('--dry-run', 'Print intended write operations without executing them')
    .option('--color', 'Enable color output', true)
    .option('--no-color', 'Disable color output');

  registerLoginCommand(program);
  registerLogoutCommand(program);
  registerUninstallCommand(program);
  registerSpecsCommands(program);
  registerGeneratedCommands(program, withEnv);
  installHelpTopics(program);
  return program;
}

function registerLoginCommand(program: Command): void {
  program
    .command('login')
    .description('Authenticate a profile with Zoho OAuth (PKCE loopback flow)')
    .option('--profile <name>', 'Profile name', 'default')
    .option('--scopes <scopes>', 'Comma-separated OAuth scopes')
    .option('--add-scopes <scopes>', 'Comma-separated OAuth scopes to add to the existing/default set')
    .option('--set-default', 'Set this profile as default')
    .action(withEnv(async (env, context) => {
      const options = context.options as Record<string, unknown>;
      const profileName =  env.options.profile ?? 'default';
      const loginOptions = await auth.resolveLoginInputOptions(
        {
          profile: profileName,
          ...(getOptionalStringOption(options, 'scopes') !== undefined ? { scopes: getOptionalStringOption(options, 'scopes') } : {}),
          ...(getOptionalStringOption(options, 'addScopes') !== undefined ? { addScopes: getOptionalStringOption(options, 'addScopes') } : {}),
          ...(getOptionalBooleanOption(options, 'setDefault') !== undefined ? { setDefault: getOptionalBooleanOption(options, 'setDefault') } : {})
        }
      );
      await auth.loginCommand(env, loginOptions);
    }));
}

function registerLogoutCommand(program: Command): void {
  program
    .command('logout')
    .description('Remove the saved OAuth session for a profile')
    .option('--profile <name>', 'Profile name', 'default')
    .option('--delete-profile', 'Also remove the stored profile metadata')
    .action(withEnv(async (env, context) => {
      const options = context.options as Record<string, unknown>;
      const logoutOptions: auth.LogoutOptions = {};
      const profile = env.options.profile ?? 'default';
      const deleteProfile = getOptionalBooleanOption(options, 'deleteProfile');
      logoutOptions.profile = profile;
      if (deleteProfile !== undefined) {
        logoutOptions.deleteProfile = deleteProfile;
      }
      await auth.logoutCommand(env, logoutOptions);
    }));
}

function registerUninstallCommand(program: Command): void {
  program
    .command('uninstall')
    .description('Delete every saved profile and OAuth token for this CLI, and remove the npm package globally')
    .requiredOption('--yes', 'Confirm the deletion and package removal (this is irreversible)')
    .action(withEnv(async (env) => {
      await auth.uninstallCommand(env, { packageName: packageJson.name, yes: true });
    }));
}

function registerSpecsCommands(program: Command): void {
  program
    .command('specs:update')
    .description('Download the latest OpenAPI specs ZIP from the CDN into the local cache for generated commands')
    .action(withEnv(async (env) => {
      await specsUpdateCommand(env);
    }));
}

export const program = buildProgram();

if (!process.env.WD_CLI_TEST) {
  void main(program);
}

async function main(program: Command): Promise<void> {
  try {
    await program.parseAsync(process.argv);
  } catch (error) {
    const cliError = toCliError(error);
    writeError(`Error: ${cliError.message}`);

    if (cliError.details && (program.opts() as { verbose?: boolean }).verbose) {
      writeError(safeJsonStringify(cliError.details));
    }

    process.exitCode = cliError.exitCode;
  }
}

interface ActionContext {
  args: unknown[];
  options: Record<string, unknown>;
  command: Command;
}

function withEnv(
  handler: (env: Awaited<ReturnType<typeof createEnvironment>>, context: ActionContext) => Promise<void>
): (...args: unknown[]) => Promise<void> {
  return async (...args: unknown[]): Promise<void> => {
    const command = extractCommand(args);
    const globalOptions = command.optsWithGlobals() as {
      profile?: string;
      compact?: boolean;
      json?: boolean;
      raw?: boolean;
      verbose?: boolean;
      dryRun?: boolean;
      color?: boolean;
    };

    const runtimeOptions: RuntimeOptions = {};
    if (globalOptions.profile !== undefined) runtimeOptions.profile = globalOptions.profile;
    if (globalOptions.compact !== undefined) runtimeOptions.compact = globalOptions.compact;
    if (globalOptions.json !== undefined) runtimeOptions.json = globalOptions.json;
    if (globalOptions.raw !== undefined) runtimeOptions.raw = globalOptions.raw;
    if (globalOptions.verbose !== undefined) runtimeOptions.verbose = globalOptions.verbose;
    if (globalOptions.dryRun !== undefined) runtimeOptions.dryRun = globalOptions.dryRun;
    if (globalOptions.color !== undefined) runtimeOptions.color = globalOptions.color;

    const env = await createEnvironment(runtimeOptions);
    const context = buildActionContext(args, command);
    await handler(env, context);
    process.exitCode = ExitCode.Success;
  };
}

function buildActionContext(args: unknown[], command: Command): ActionContext {
  const maybeLocalOptions = args.at(-2);
  const hasLocalOptionsObject = isPlainObject(maybeLocalOptions) && !isCommand(maybeLocalOptions);
  const options = hasLocalOptionsObject
    ? (maybeLocalOptions as Record<string, unknown>)
    : (command.opts() as Record<string, unknown>);
  const consumedTrailingArgs = hasLocalOptionsObject ? 2 : 1;

  return {
    options,
    command,
    args: args.slice(0, Math.max(0, args.length - consumedTrailingArgs))
  };
}

function extractCommand(args: unknown[]): Command {
  const candidate = args.at(-1);
  if (!isCommand(candidate)) {
    throw new Error('Unable to resolve command context from action handler args.');
  }

  return candidate;
}

function isCommand(value: unknown): value is Command {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const maybe = value as Partial<Command>;
  return typeof maybe.opts === 'function' && typeof maybe.optsWithGlobals === 'function';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function getOptionalStringOption(options: Record<string, unknown>, key: string): string | undefined {
  const value = options[key];
  if (typeof value === 'string' && value.trim() !== '') {
    return value;
  }

  return undefined;
}

function getOptionalBooleanOption(options: Record<string, unknown>, key: string): boolean | undefined {
  const value = options[key];
  if (typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'string' && value.trim() !== '') {
    return parseBoolean(value);
  }

  return undefined;
}


function parseBoolean(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  if (['true', '1', 'yes', 'y'].includes(normalized)) return true;
  if (['false', '0', 'no', 'n'].includes(normalized)) return false;
  throw new Error(`Invalid boolean: ${value}`);
}

function installHelpTopics(program: Command): void {
  const reserved = new Set(program.commands.filter((command) => !command.name().includes(':')).map((command) => command.name()));

  const topicNames = [...new Set(
    program.commands
      .map((command) => command.name())
      .filter((name) => name.includes(':'))
      .map((name) => name.split(':')[0] ?? '')
      .filter((name): name is string => Boolean(name))
      .filter((name) => !reserved.has(name))
  )].sort();

  for (const topicName of topicNames) {
    installNamespacedHelpTopic(program, topicName);
  }

  markNamespacedCommandsAsHidden(program);
}

function installNamespacedHelpTopic(program: Command, topicName: string): void {
  const flatCommands = program.commands.filter((command) => command.name().startsWith(`${topicName}:`));
  if (flatCommands.length === 0) {
    return;
  }

  const topic = program.command(topicName)
    .description(`List generated ${topicName}:* commands`)
    .summary(`List generated ${topicName}:* commands`)
    .action(() => {
      topic.outputHelp();
    });

  const topicCommand = topic as Command & { _topicCommands?: Command[] | undefined };
  topicCommand._topicCommands = [...flatCommands].sort((left, right) => left.name().localeCompare(right.name()));
}

function markNamespacedCommandsAsHidden(program: Command): void {
  for (const command of program.commands) {
    if (!command.name().includes(':')) {
      continue;
    }
    (command as Command & { _hidden?: boolean })._hidden = true;
  }
}

function formatRootAwareHelp(cmd: Command, helper: Help): string {
  const topicCommands = (cmd as Command & { _topicCommands?: Command[] | undefined })._topicCommands;
  if (topicCommands) {
    return formatTopicHelp(cmd, helper, topicCommands);
  }

  if (cmd.parent) {
    return formatCommandHelp(cmd, helper);
  }

  const lines: string[] = [
    helper.styleTitle('Zoho WorkDrive CLI'),
    'OAS-driven Node.js command line for WorkDrive automation',
    ''
  ];

  const optionList = helper.visibleOptions(cmd).map((option) =>
    helper.formatItem(
      helper.styleOptionTerm(helper.optionTerm(option)),
      helper.padWidth(cmd, helper),
      helper.styleOptionDescription(helper.optionDescription(option)),
      helper
    )
  );
  if (optionList.length > 0) {
    lines.push(helper.styleTitle('Options:'), ...optionList, '');
  }

  const authCommands = buildCommandItems(cmd, ['login', 'logout', 'uninstall'], helper);
  const maintenanceCommands = buildCommandItems(cmd, ['specs:update'], helper);
  const topics = buildTopicItems(cmd, helper);

  if (authCommands.length > 0) {
    lines.push(helper.styleTitle('Auth:'), ...authCommands, '');
  }

  if (maintenanceCommands.length > 0) {
    lines.push(helper.styleTitle('Maintenance:'), ...maintenanceCommands, '');
  }

  if (topics.length > 0) {
    lines.push(helper.styleTitle('Generated Command Groups:'), ...topics, '');
  }

  lines.push(
    'Examples:',
    '  workdrive login --help',
    '  workdrive sharing --help',
    '  workdrive sharing:update-role --help',
    '  workdrive files:get --help',
    ''
  );

  return lines.join('\n');
}

function formatTopicHelp(cmd: Command, helper: Help, commands: Command[]): string {
  const lines: string[] = [`Usage: ${helper.commandUsage(cmd)}`, '', cmd.description(), ''];

  const optionSections = buildOptionSections(cmd, helper);
  if (optionSections.length > 0) {
    lines.push(...optionSections, '');
  }

  const commandItems = commands.map((command) =>
    helper.formatItem(
      helper.styleSubcommandTerm(command.name()),
      40,
      helper.styleSubcommandDescription(command.summary() || command.description()),
      helper
    )
  );

  lines.push(helper.styleTitle('Commands:'), ...commandItems, '');
  lines.push('Examples:', `  workdrive ${pickTopicExampleCommand(commands, cmd.name())} --help`, '');
  return lines.join('\n');
}

function formatCommandHelp(cmd: Command, helper: Help): string {
  const lines: string[] = [`Usage: ${helper.commandUsage(cmd)}`, ''];

  const description = cmd.description();
  if (description) {
    lines.push(description, '');
  }

  const optionSections = buildOptionSections(cmd, helper);
  if (optionSections.length > 0) {
    lines.push(...optionSections, '');
  }

  return lines.join('\n');
}

function buildOptionSections(cmd: Command, helper: Help): string[] {
  const visibleOptions = helper.visibleOptions(cmd);
  const required = visibleOptions.filter((option) => isMandatoryOption(option));
  const optional = visibleOptions.filter((option) => !isMandatoryOption(option));
  const lines: string[] = [];

  if (required.length > 0) {
    lines.push(helper.styleTitle('Required options:'), ...formatOptions(cmd, helper, required));
  }

  if (optional.length > 0) {
    if (lines.length > 0) {
      lines.push('');
    }
    lines.push(helper.styleTitle('Optional options:'), ...formatOptions(cmd, helper, optional));
  }

  return lines;
}

function formatOptions(cmd: Command, helper: Help, options: ReturnType<Help['visibleOptions']>): string[] {
  return options.map((option) =>
    helper.formatItem(
      helper.styleOptionTerm(helper.optionTerm(option)),
      helper.padWidth(cmd, helper),
      helper.styleOptionDescription(helper.optionDescription(option)),
      helper
    )
  );
}

function isMandatoryOption(option: unknown): boolean {
  if (!option || typeof option !== 'object') {
    return false;
  }

  const maybe = option as { mandatory?: boolean | undefined };
  return Boolean(maybe.mandatory);
}

function buildTopicItems(cmd: Command, helper: Help): string[] {
  return cmd.commands
    .filter((command) => !command.parent?.parent && !command.name().includes(':') && command.name() !== 'login' && command.name() !== 'logout')
    .filter((command) => Boolean((command as Command & { _topicCommands?: Command[] | undefined })._topicCommands))
    .map((command) => helper.formatItem(command.name(), 30, command.summary() || command.description(), helper));
}

function buildCommandItems(cmd: Command, commandNames: string[], helper: Help): string[] {
  return commandNames
    .map((commandName) => cmd.commands.find((command) => command.name() === commandName))
    .filter((command): command is Command => Boolean(command))
    .map((command) =>
      helper.formatItem(
        helper.styleSubcommandTerm(helper.subcommandTerm(command)),
        34,
        helper.styleSubcommandDescription(helper.subcommandDescription(command)),
        helper
      )
    );
}

function pickTopicExampleCommand(commands: Command[], topicName: string): string {
  const preferredSuffixes = [':list', ':get', ':create', ':download'];
  for (const suffix of preferredSuffixes) {
    const match = commands.find((command) => command.name().endsWith(suffix));
    if (match) {
      return match.name();
    }
  }

  return commands[0]?.name() ?? `${topicName}:...`;
}
