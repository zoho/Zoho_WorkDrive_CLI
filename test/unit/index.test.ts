import { Command, Help } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  resolveLoginInputOptions: vi.fn(),
  loginCommand: vi.fn(),
  logoutCommand: vi.fn(),
  uninstallCommand: vi.fn(),
  specsUpdateCommand: vi.fn(),
  createEnvironment: vi.fn(),
  writeError: vi.fn(),
  withEnv: undefined as undefined | ((handler: (env: unknown, ctx: unknown) => Promise<void>) => (...args: unknown[]) => Promise<void>),
  useReal: false,
  generated: [] as Array<{ name: string; description?: string; summary?: string; arg?: boolean; renameAfterReads?: number; emptyTopicName?: boolean }>
}));

vi.mock('../../src/core/commands/auth.js', () => ({
  resolveLoginInputOptions: mocks.resolveLoginInputOptions,
  loginCommand: mocks.loginCommand,
  logoutCommand: mocks.logoutCommand,
  uninstallCommand: mocks.uninstallCommand
}));
vi.mock('../../src/core/commands/specs.js', () => ({ specsUpdateCommand: mocks.specsUpdateCommand }));
vi.mock('../../src/core/session.js', () => ({ createEnvironment: mocks.createEnvironment }));
vi.mock('../../src/core/output/formatter.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/output/formatter.js')>();
  return { ...actual, writeError: mocks.writeError };
});
vi.mock('../../src/core/discovery/register-generated-commands.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/discovery/register-generated-commands.js')>();
  return {
    registerGeneratedCommands: (program: Command, withEnv: typeof mocks.withEnv) => {
      if (mocks.useReal) {
        (actual.registerGeneratedCommands as unknown as (p: Command, w: unknown) => void)(program, withEnv);
        return;
      }
      mocks.withEnv = withEnv;
      for (const spec of mocks.generated) {
        const cmd = program.command(spec.name);
        if (spec.description !== undefined) cmd.description(spec.description);
        if (spec.summary !== undefined) cmd.summary(spec.summary);
        if (spec.arg) cmd.argument('[id]');
        cmd.action(withEnv!(async () => undefined));
        if (spec.emptyTopicName) {
          const emptyTopic = { includes: () => true, startsWith: () => false, split: () => [] as string[] };
          cmd.name = (() => emptyTopic) as unknown as typeof cmd.name;
        }
        if (spec.renameAfterReads !== undefined) {
          let reads = 0;
          const limit = spec.renameAfterReads;
          cmd.name = ((): string => (reads++ < limit ? spec.name : 'plain')) as typeof cmd.name;
        }
      }
    }
  };
});

type Cli = typeof import('../../src/cli/index.js');

async function load(): Promise<Cli> {
  vi.resetModules();
  process.env.WD_CLI_TEST = '1';
  return import('../../src/cli/index.js');
}

const DEFAULT_GENERATED = [
  { name: 'files:list', description: 'List files', summary: 'List summary' },
  { name: 'files:get', description: 'Get file' },
  { name: 'files:other' },
  { name: 'sharing:get', description: 'Get share' },
  { name: 'teams:create', description: 'Create team' },
  { name: 'labels:download', description: 'Download label' },
  { name: 'misc:zzz', description: 'Misc' },
  { name: 'misc:aaa', description: 'Misc' },
  { name: 'reserved', description: 'Reserved top-level' },
  { name: 'reserved:child', description: 'Child of reserved' },
  { name: 'withargs:list', description: 'With arg', arg: true },
  { name: ':nameless', description: 'Empty topic prefix' }
];

describe('cli index', () => {
  const savedTest = process.env.WD_CLI_TEST;
  const savedArgv = process.argv;
  const savedExit = process.exitCode;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.generated = DEFAULT_GENERATED.map((g) => ({ ...g }));
    mocks.createEnvironment.mockImplementation(async (options: unknown) => ({ options }));
    mocks.resolveLoginInputOptions.mockImplementation(async (o: unknown) => ({ resolved: o }));
    process.exitCode = undefined;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (savedTest === undefined) delete process.env.WD_CLI_TEST;
    else process.env.WD_CLI_TEST = savedTest;
    process.argv = savedArgv;
    process.exitCode = savedExit;
  });

  async function run(args: string[], mutate?: (program: Command) => void): Promise<Command> {
    const { buildProgram } = await load();
    const program = buildProgram();
    program.exitOverride();
    mutate?.(program);
    await program.parseAsync(['node', 'workdrive', ...args]);
    return program;
  }

  describe('commands', () => {
    it('runs login with all options and global flags', async () => {
      await run(['--compact', '--json', '--raw', '--verbose', '--dry-run', '--no-color', 'login', '--scopes', 'a,b', '--add-scopes', 'c', '--set-default']);
      expect(mocks.resolveLoginInputOptions).toHaveBeenCalledWith(expect.objectContaining({ scopes: 'a,b', addScopes: 'c', setDefault: true }));
      expect(mocks.loginCommand).toHaveBeenCalledTimes(1);
      const runtime = mocks.createEnvironment.mock.calls[0]![0];
      expect(runtime).toMatchObject({ compact: true, json: true, raw: true, verbose: true, dryRun: true, color: false });
      expect(process.exitCode).toBe(0);
    });

    it('runs login with defaults and no optional values', async () => {
      await run(['login']);
      const arg = mocks.resolveLoginInputOptions.mock.calls[0]![0];
      expect(arg).toEqual({ profile: expect.any(String) });
      expect(arg).not.toHaveProperty('scopes');
      expect(arg).not.toHaveProperty('setDefault');
      expect(mocks.createEnvironment.mock.calls[0]![0]).not.toHaveProperty('compact');
    });

    it('falls back to the default profile when the env has none', async () => {
      mocks.createEnvironment.mockResolvedValue({ options: {} });
      await run(['login']);
      expect(mocks.resolveLoginInputOptions).toHaveBeenCalledWith({ profile: 'default' });
      await run(['logout']);
      expect(mocks.logoutCommand).toHaveBeenCalledWith(expect.anything(), { profile: 'default' });
    });

    it('applies the global profile option', async () => {
      await run(['--profile', 'work', 'login']);
      expect(mocks.createEnvironment.mock.calls[0]![0]).toHaveProperty('profile');
    });

    it('interprets string option values', async () => {
      const set = (value: unknown) => (program: Command) => {
        program.commands.find((c) => c.name() === 'login')!.setOptionValue('setDefault', value);
      };
      for (const [value, expected] of [['yes', true], ['Y', true], ['1', true], ['true', true], ['no', false], ['n', false], ['0', false], ['false', false]] as const) {
        mocks.resolveLoginInputOptions.mockClear();
        await run(['login'], set(value));
        expect(mocks.resolveLoginInputOptions.mock.calls[0]![0].setDefault).toBe(expected);
      }
      mocks.resolveLoginInputOptions.mockClear();
      await run(['login'], set('  '));
      expect(mocks.resolveLoginInputOptions.mock.calls[0]![0]).not.toHaveProperty('setDefault');
      mocks.resolveLoginInputOptions.mockClear();
      await run(['login'], set(42));
      expect(mocks.resolveLoginInputOptions.mock.calls[0]![0]).not.toHaveProperty('setDefault');
      await expect(run(['login'], set('maybe'))).rejects.toThrow('Invalid boolean: maybe');
    });

    it('treats blank string options as unset', async () => {
      await run(['login', '--scopes', '   ']);
      expect(mocks.resolveLoginInputOptions.mock.calls[0]![0]).not.toHaveProperty('scopes');
    });

    it('runs logout with and without --delete-profile', async () => {
      await run(['logout']);
      expect(mocks.logoutCommand.mock.calls[0]![1]).not.toHaveProperty('deleteProfile');
      await run(['logout', '--delete-profile']);
      expect(mocks.logoutCommand.mock.calls[1]![1]).toMatchObject({ deleteProfile: true });
    });

    it('runs uninstall', async () => {
      await run(['uninstall', '--yes']);
      expect(mocks.uninstallCommand).toHaveBeenCalledWith(expect.anything(), { packageName: expect.any(String), yes: true });
    });

    it('runs specs:update', async () => {
      await run(['specs:update']);
      expect(mocks.specsUpdateCommand).toHaveBeenCalledWith(expect.anything());
    });

    it('prints topic help when a topic command is run', async () => {
      const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      await run(['files']);
      expect(out.mock.calls.join('')).toContain('files:list');
    });

    it('exports a program', async () => {
      const cli = await load();
      expect(cli.program).toBeInstanceOf(Command);
    });
  });

  describe('withEnv / action context', () => {
    it('builds context from args shapes', async () => {
      await load().then((m) => m.buildProgram());
      const seen: Array<{ args: unknown[]; options: unknown }> = [];
      const wrapped = mocks.withEnv!(async (_env, ctx) => {
        seen.push(ctx as { args: unknown[]; options: unknown });
      });
      const cmd = new Command('x').option('--k <v>');
      cmd.setOptionValue('k', 'v');

      await wrapped('a', { local: 1 }, cmd);
      expect(seen[0]).toMatchObject({ args: ['a'], options: { local: 1 } });

      await wrapped(cmd);
      expect(seen[1]).toMatchObject({ args: [], options: { k: 'v' } });

      await wrapped('a', cmd);
      expect(seen[2]!.args).toEqual(['a']);

      await wrapped(null, cmd);
      expect(seen[3]!.options).toEqual({ k: 'v' });

      await wrapped(['arr'], cmd);
      expect(seen[4]!.options).toEqual({ k: 'v' });

      await wrapped(new Command('other'), cmd);
      expect(seen[5]!.options).toEqual({ k: 'v' });

      await wrapped({ opts: 1 }, cmd);
      expect(seen[6]!.options).toEqual({ opts: 1 });
      await wrapped({ opts: 1 }, {}, cmd);
      expect(seen[7]!.options).toEqual({});
    });

    it('rejects when no command can be resolved', async () => {
      await load().then((m) => m.buildProgram());
      const wrapped = mocks.withEnv!(async () => undefined);
      await expect(wrapped()).rejects.toThrow('Unable to resolve command context');
      await expect(wrapped(null)).rejects.toThrow('Unable to resolve command context');
      await expect(wrapped('str')).rejects.toThrow('Unable to resolve command context');
      await expect(wrapped({ opts: () => ({}) })).rejects.toThrow('Unable to resolve command context');
    });
  });

  describe('main', () => {
    async function runMain(argv: string[], failWith?: (errors: typeof import('../../src/core/errors.js')) => Error): Promise<void> {
      vi.resetModules();
      delete process.env.WD_CLI_TEST;
      process.argv = ['node', 'workdrive', ...argv];
      if (failWith) {
        const errors = await import('../../src/core/errors.js');
        mocks.logoutCommand.mockRejectedValue(failWith(errors));
      }
      await import('../../src/cli/index.js');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    it('runs the program on import when not in test mode', async () => {
      await runMain(['logout']);
      expect(mocks.logoutCommand).toHaveBeenCalled();
      expect(mocks.writeError).not.toHaveBeenCalled();
    });

    it('reports errors with details when verbose', async () => {
      const { ExitCode } = await import('../../src/core/errors.js');
      await runMain(['--verbose', 'logout'], (e) => new e.CliError('boom', e.ExitCode.AuthError, { why: 'x' }));
      expect(mocks.writeError).toHaveBeenCalledWith('Error: boom');
      expect(mocks.writeError).toHaveBeenCalledWith(expect.stringContaining('"why"'));
      expect(process.exitCode).toBe(ExitCode.AuthError);
    });

    it('omits details when not verbose or absent', async () => {
      await runMain(['logout'], (e) => new e.CliError('boom', e.ExitCode.ApiError, { why: 'x' }));
      expect(mocks.writeError).toHaveBeenCalledTimes(1);

      mocks.writeError.mockClear();
      await runMain(['--verbose', 'logout'], (e) => new e.CliError('plain', e.ExitCode.ApiError));
      expect(mocks.writeError).toHaveBeenCalledTimes(1);
    });
  });

  describe('help formatting', () => {
    it('renders root help', async () => {
      const { buildProgram } = await load();
      const text = buildProgram().helpInformation();
      expect(text).toContain('Zoho WorkDrive CLI');
      expect(text).toContain('Options:');
      expect(text).toContain('Auth:');
      expect(text).toContain('Maintenance:');
      expect(text).toContain('Generated Command Groups:');
      expect(text).toContain('Examples:');
      expect(text).not.toContain('files:list ');
    });

    it('skips a help topic whose generated commands vanish before the topic is installed', async () => {
      // name() is read by the reserved-name scan and the topic-name scan, then reports a plain name
      mocks.generated = [{ name: 'aaa:gone', renameAfterReads: 2 }];
      const { buildProgram } = await load();
      const program = buildProgram();
      expect(program.commands.map((command) => command.name())).not.toContain('aaa');
    });

    it('ignores a generated command whose name has no topic segment', async () => {
      mocks.generated = [{ name: 'odd:cmd', emptyTopicName: true }];
      const { buildProgram } = await load();
      const program = buildProgram();
      expect(program.commands.map((command) => command.name()).filter((name) => name === '')).toEqual([]);
    });

    it('falls back to a placeholder example when a topic lists no commands', async () => {
      const { buildProgram } = await load();
      const program = buildProgram();
      const topic = program.commands.find((command) => command.name() === 'files') as Command & { _topicCommands?: Command[] };
      topic._topicCommands = [];
      expect(topic.helpInformation()).toContain('workdrive files:... --help');
    });

    it('renders root help with nothing optional', async () => {
      const { buildProgram } = await load();
      const program = buildProgram();
      for (const option of program.options) option.hidden = true;
      program.helpOption(false);
      (program.commands as Command[]).splice(0, program.commands.length);
      const text = program.helpInformation();
      expect(text).not.toContain('Options:');
      expect(text).not.toContain('Auth:');
      expect(text).not.toContain('Maintenance:');
      expect(text).not.toContain('Generated Command Groups:');
    });

    it('filters nested and parentless commands from topic listing', async () => {
      const { buildProgram } = await load();
      const program = buildProgram();
      const parentless = new Command('parentless');
      (parentless as unknown as { _topicCommands: Command[] })._topicCommands = [];
      const nested = new Command('nested');
      (nested as unknown as { _topicCommands: Command[] })._topicCommands = [];
      program.commands.find((c) => c.name() === 'files')!.addCommand(nested);
      (program.commands as Command[]).push(parentless, nested);
      const text = program.helpInformation();
      expect(text).toContain('parentless');
      expect(text).not.toContain('nested');
    });

    it('renders topic help with preferred example commands', async () => {
      const { buildProgram } = await load();
      const program = buildProgram();
      const help = (name: string) => program.commands.find((c) => c.name() === name)!.helpInformation();

      const files = help('files');
      expect(files).toContain('Commands:');
      expect(files).toContain('List summary');
      expect(files).toContain('workdrive files:list --help');
      expect(help('sharing')).toContain('workdrive sharing:get --help');
      expect(help('teams')).toContain('workdrive teams:create --help');
      expect(help('labels')).toContain('workdrive labels:download --help');
      expect(help('misc')).toContain('workdrive misc:aaa --help');
      expect(program.commands.find((c) => c.name() === 'reserved:child')).toBeDefined();
    });

    it('renders topic help without options', async () => {
      const { buildProgram } = await load();
      const program = buildProgram();
      const topic = program.commands.find((c) => c.name() === 'files')!;
      topic.helpOption(false);
      expect(topic.helpInformation()).not.toContain('options:');
    });

    it('renders command help with required and optional options', async () => {
      const { buildProgram } = await load();
      const program = buildProgram();
      const uninstall = program.commands.find((c) => c.name() === 'uninstall')!.helpInformation();
      expect(uninstall).toContain('Required options:');
      expect(uninstall).toContain('Optional options:');
      const login = program.commands.find((c) => c.name() === 'login')!.helpInformation();
      expect(login).not.toContain('Required options:');
      expect(login).toContain('Optional options:');
    });

    it('renders command help without description or options', async () => {
      const { buildProgram } = await load();
      const program = buildProgram();
      const cmd = program.commands.find((c) => c.name() === 'files:other')!;
      cmd.helpOption(false);
      const text = cmd.helpInformation();
      expect(text).toContain('Usage:');
      expect(text).not.toContain('options:');
    });

    it('treats malformed options as not mandatory', async () => {
      const { buildProgram } = await load();
      const program = buildProgram();
      vi.spyOn(Help.prototype, 'visibleOptions').mockReturnValue([null, 'str', { mandatory: true }] as never);
      vi.spyOn(Help.prototype, 'optionTerm').mockReturnValue('--x');
      vi.spyOn(Help.prototype, 'optionDescription').mockReturnValue('desc');
      vi.spyOn(Help.prototype, 'padWidth').mockReturnValue(10);
      const text = program.commands.find((c) => c.name() === 'login')!.helpInformation();
      expect(text).toContain('Required options:');
      expect(text).toContain('Optional options:');
    });
  });
});

describe('CLI command surface', () => {
  const savedTest = process.env.WD_CLI_TEST;

  beforeEach(() => {
    mocks.useReal = true;
  });

  afterEach(() => {
    mocks.useReal = false;
    if (savedTest === undefined) delete process.env.WD_CLI_TEST;
    else process.env.WD_CLI_TEST = savedTest;
  });

  it('registers login/logout plus generated OAS commands', async () => {
    process.env.WD_CLI_TEST = '1';
    const { buildProgram } = await import('../../src/cli/index.js');
    const program = buildProgram();
    const names = program.commands.map((cmd) => cmd.name());

    const required = [
      'login',
      'logout',
      'specs:update',
      'search',
      'search:records',
      'sharing:get',
      'sharing:create:publish',
      'sharing:update-role',
      'follow-updates:follow',
      'changes:list',
      'files:list',
      'files:get',
      'files:download',
      'links:get',
      'labels:create',
      'labels:add-resource',
      'teams:info',
      'templates:permissions',
      'versions:download',
      'teamfolders:files',
      'private-space:get',
      'member-files:recent'
    ];

    const forbidden = [
      'profile',
      'whoami',
      'api:list',
      'api:describe',
      'api:call',
      'ls',
      'info',
      'mkdir',
      'rm',
      'trash',
      'restore',
      'mv',
      'cp',
      'upload',
      'download',
      'share'
    ];

    for (const name of required) {
      expect(names).toContain(name);
    }

    for (const name of forbidden) {
      expect(names).not.toContain(name);
    }
  });

  it('adds generated options to OAS-derived commands', async () => {
    process.env.WD_CLI_TEST = '1';
    const { buildProgram } = await import('../../src/cli/index.js');
    const program = buildProgram();

    const sharingPublish = program.commands.find((cmd) => cmd.name() === 'sharing:create:publish');
    const sharingUpdateRole = program.commands.find((cmd) => cmd.name() === 'sharing:update-role');
    const filesDownload = program.commands.find((cmd) => cmd.name() === 'files:download');
    const versionsDownload = program.commands.find((cmd) => cmd.name() === 'versions:download');
    const searchRecords = program.commands.find((cmd) => cmd.name() === 'search:records');
    const filesMultiTrash = program.commands.find((cmd) => cmd.name() === 'files:multi-trash');

    expect(sharingPublish?.options.some((option) => option.long === '--resource-id')).toBe(true);
    expect(sharingPublish?.options.some((option) => option.long === '--role-id')).toBe(true);
    expect(sharingUpdateRole?.options.some((option) => option.long === '--share-id')).toBe(true);
    expect(sharingUpdateRole?.options.some((option) => option.long === '--role-id')).toBe(true);
    expect(filesDownload?.options.some((option) => option.long === '--resource-id')).toBe(true);
    expect(filesDownload?.options.some((option) => option.long === '--version-number')).toBe(true);
    expect(filesDownload?.options.some((option) => option.long === '--out')).toBe(true);
    expect(versionsDownload?.options.some((option) => option.long === '--version-number')).toBe(true);
    expect(searchRecords?.options.some((option) => option.long === '--search-all')).toBe(true);
    expect(searchRecords?.options.some((option) => option.long === '--search-name')).toBe(true);
    expect(searchRecords?.options.some((option) => option.long === '--search-content')).toBe(true);
    expect(filesMultiTrash?.options.some((option) => option.long === '--body-json')).toBe(true);
    expect(filesMultiTrash?.options.some((option) => option.long === '--data')).toBe(false);
  });

  it('creates top-level help topics for generated namespaces', async () => {
    process.env.WD_CLI_TEST = '1';
    const { buildProgram } = await import('../../src/cli/index.js');
    const program = buildProgram();

    const sharingTopic = program.commands.find((cmd) => cmd.name() === 'sharing');
    const filesTopic = program.commands.find((cmd) => cmd.name() === 'files');
    const labelsTopic = program.commands.find((cmd) => cmd.name() === 'labels');

    expect(sharingTopic?.summary()).toContain('sharing');
    expect(filesTopic?.summary()).toContain('files');
    expect(labelsTopic?.summary()).toContain('labels');
  });

  it('separates required and optional flags in command help', async () => {
    process.env.WD_CLI_TEST = '1';
    const { buildProgram } = await import('../../src/cli/index.js');
    const program = buildProgram();
    const command = program.commands.find((cmd) => cmd.name() === 'sharing:update-role');

    const help = command?.helpInformation() ?? '';

    expect(help).toContain('Required options:');
    expect(help).toContain('--share-id <value>');
    expect(help).toContain('--role-id <value>');
    expect(help).toContain('Optional options:');
    expect(help).not.toContain('--body-json <json>');
    expect(help).not.toContain('--out <path>');
    expect(help).not.toContain('--headers-json <json>');
  });

  it('shows required generated body flags in command help', async () => {
    process.env.WD_CLI_TEST = '1';
    const { buildProgram } = await import('../../src/cli/index.js');
    const program = buildProgram();
    const command = program.commands.find((cmd) => cmd.name() === 'files:create');

    const help = command?.helpInformation() ?? '';

    expect(help).toContain('Required options:');
    expect(help).toContain('--name <value>');
    expect(help).toContain('--parent-id <value>');
    expect(help).toContain('Optional options:');
    expect(help).not.toContain('--body-json <json>');
    expect(help).not.toContain('--body-file <path>');
  });

  it('hides generic override flags for simple read commands and shows them for raw-body commands', async () => {
    process.env.WD_CLI_TEST = '1';
    const { buildProgram } = await import('../../src/cli/index.js');
    const program = buildProgram();
    const filesGet = program.commands.find((cmd) => cmd.name() === 'files:get');
    const filesMultiTrash = program.commands.find((cmd) => cmd.name() === 'files:multi-trash');
    const filesDownload = program.commands.find((cmd) => cmd.name() === 'files:download');

    const filesGetHelp = filesGet?.helpInformation() ?? '';
    const filesMultiTrashHelp = filesMultiTrash?.helpInformation() ?? '';
    const filesDownloadHelp = filesDownload?.helpInformation() ?? '';

    expect(filesGetHelp).not.toContain('--body-json <json>');
    expect(filesGetHelp).not.toContain('--body-file <path>');
    expect(filesGetHelp).not.toContain('--headers-json <json>');
    expect(filesGetHelp).not.toContain('--out <path>');

    expect(filesMultiTrashHelp).toContain('--body-json <json>');
    expect(filesMultiTrashHelp).toContain('--body-file <path>');
    expect(filesMultiTrashHelp).not.toContain('--data <value>');

    expect(filesDownloadHelp).toContain('--out <path>');
    expect(filesDownloadHelp).not.toContain('--body-json <json>');
  });

  it('accepts search:records with a single search key', async () => {
    process.env.WD_CLI_TEST = '1';
    const { buildProgram } = await import('../../src/cli/index.js');
    const program = buildProgram();
    const searchRecords = program.commands.find((c) => c.name() === 'search:records');
    expect(searchRecords?.options.some((option) => option.long === '--search-all')).toBe(true);
    expect(searchRecords?.options.some((option) => option.long === '--search-name')).toBe(true);
    expect(searchRecords?.options.some((option) => option.long === '--search-content')).toBe(true);
  });

  it('search:records registers all three search key flags as independent options', async () => {
    process.env.WD_CLI_TEST = '1';
    const { buildProgram } = await import('../../src/cli/index.js');
    const program = buildProgram();
    const searchRecords = program.commands.find((c) => c.name() === 'search:records');
    const searchFlags = ['--search-all', '--search-name', '--search-content'];
    for (const flag of searchFlags) {
      expect(
        searchRecords?.options.some((option) => option.long === flag),
        `expected ${flag} to be registered`
      ).toBe(true);
    }
    // All three flags are independent — no CLI-level exclusivity enforcement
    const combined = searchFlags.filter(
      (flag) => searchRecords?.options.some((option) => option.long === flag)
    );
    expect(combined).toHaveLength(3);
  });
});

describe('normalized generated namespaces', () => {
  const savedTest = process.env.WD_CLI_TEST;

  beforeEach(() => {
    mocks.useReal = true;
  });

  afterEach(() => {
    mocks.useReal = false;
    if (savedTest === undefined) delete process.env.WD_CLI_TEST;
    else process.env.WD_CLI_TEST = savedTest;
  });

  it('does not leave legacy raw topic names in the registered CLI surface', async () => {
    process.env.WD_CLI_TEST = '1';
    const { buildProgram } = await import('../../src/cli/index.js');
    const program = buildProgram();
    const names = program.commands.map((command) => command.name());

    const requiredTopics = [
      'follow-updates',
      'changes',
      'private-space',
      'member-files',
      'data-templates'
    ];
    const forbiddenTopics = [
      'followupdates',
      'get-recent-changes',
      'my-folders-files',
      'team-member-files',
      'data-templates-and-custom-fields'
    ];

    for (const topic of requiredTopics) {
      expect(names).toContain(topic);
    }

    for (const topic of forbiddenTopics) {
      expect(names).not.toContain(topic);
    }
  });
});
