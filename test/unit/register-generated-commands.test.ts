import { Command } from 'commander';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  apiCallCommand: vi.fn(async () => undefined),
  readApiOperation: vi.fn(async () => ({ data: { attributes: {} } })),
  overrideDefinitions: undefined as unknown
}));

vi.mock('../../src/core/commands/api.js', () => ({
  apiCallCommand: mocks.apiCallCommand,
  readApiOperation: mocks.readApiOperation
}));
vi.mock('../../src/core/discovery/command-generator.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/discovery/command-generator.js')>();
  return {
    ...actual,
    buildGeneratedCommands: (...args: Parameters<typeof actual.buildGeneratedCommands>) => {
      if (mocks.overrideDefinitions) {
        const definitions = mocks.overrideDefinitions;
        mocks.overrideDefinitions = undefined;
        return definitions as ReturnType<typeof actual.buildGeneratedCommands>;
      }
      return actual.buildGeneratedCommands(...args);
    }
  };
});

import { CliError } from '../../src/core/errors.js';
import {
  type GeneratedCommandDefinition,
  type GeneratedCommandParam,
  buildGeneratedCommands
} from '../../src/core/discovery/command-generator.js';
import { buildGeneratedBody, registerGeneratedCommands } from '../../src/core/discovery/register-generated-commands.js';
import { loadSpecRegistrySync } from '../../src/core/discovery/spec-registry.js';

describe('generated command body builder', () => {
  it('does not carry OpenAPI example attribute defaults when CLI flags are provided', () => {
    const definition = buildGeneratedCommands(loadSpecRegistrySync()).find(
      (command) => command.commandName === 'links:create:custom-link'
    );
    expect(definition).toBeDefined();

    const body = buildGeneratedBody(definition!, {
      resource_id: 'file_1',
      link_name: 'wdcli-e2e-link',
      request_user_data: false,
      allow_download: true,
      password_text: 'secret',
      role_id: 34
    }) as { data?: { type?: string; attributes?: Record<string, unknown> } };

    expect(body).toEqual({
      data: {
        type: 'links',
        attributes: {
          resource_id: 'file_1',
          link_name: 'wdcli-e2e-link',
          request_user_data: false,
          allow_download: true,
          password_text: 'secret',
          role_id: 34
        }
      }
    });
  });
});

function def(overrides: Partial<GeneratedCommandDefinition> = {}): GeneratedCommandDefinition {
  return {
    commandName: 'x:cmd',
    operationId: 'Op',
    description: 'desc',
    examples: [],
    params: [],
    bodyParamPath: [],
    requestContentTypes: [],
    requestBodyRequired: false,
    responseContentTypes: [],
    hasBinaryResponse: false,
    ...overrides
  };
}

function param(name: string, overrides: Partial<GeneratedCommandParam> = {}): GeneratedCommandParam {
  const flag = `--${name}`;
  return {
    name,
    flag,
    optionKey: name,
    location: 'query',
    required: false,
    type: 'string',
    ...overrides
  };
}

describe('buildGeneratedBody edge cases', () => {
  it('returns undefined when nothing is required or provided', () => {
    expect(buildGeneratedBody(def(), {})).toBeUndefined();
  });

  it('places attributes at the body path, creating or replacing intermediate nodes', () => {
    const nested = def({ bodyParamPath: ['data', 'attributes'], requestExample: { data: { type: 't', attributes: { keep: 1 } } } });
    expect(buildGeneratedBody(nested, { a: 1 })).toEqual({ data: { type: 't', attributes: { a: 1 } } });

    const replaceNode = def({ bodyParamPath: ['data', 'attributes'], requestExample: { data: 'scalar' } });
    expect(buildGeneratedBody(replaceNode, { a: 1 })).toEqual({ data: { attributes: { a: 1 } } });

    const arrayNode = def({ bodyParamPath: ['data', 'attributes'], requestExample: { data: [] } });
    expect(buildGeneratedBody(arrayNode, { a: 1 })).toEqual({ data: { attributes: { a: 1 } } });

    const noExample = def({ bodyParamPath: ['data', 'attributes'] });
    expect(buildGeneratedBody(noExample, { a: 1 })).toEqual({ data: { attributes: { a: 1 } } });

    const arrayExample = def({ bodyParamPath: ['data'], requestExample: [1] });
    expect(buildGeneratedBody(arrayExample, { a: 1 })).toEqual({ data: { a: 1 } });

    const noPath = def({ requestExample: { ignored: true } });
    expect(buildGeneratedBody(noPath, { a: 1 })).toEqual({ a: 1 });

    const noPathNoExample = def();
    expect(buildGeneratedBody(noPathNoExample, { a: 1 })).toEqual({ a: 1 });

    const emptyLeaf = def({ bodyParamPath: ['data', ''], requestExample: { data: {} } });
    expect(buildGeneratedBody(emptyLeaf, { a: 1 })).toEqual({ data: { a: 1 } });

    const emptyLeafNoExample = def({ bodyParamPath: [''] });
    expect(buildGeneratedBody(emptyLeafNoExample, { a: 1 })).toEqual({ a: 1 });
  });

  it('falls back to the request example when the body is required but no flags were given', () => {
    expect(buildGeneratedBody(def({ requestBodyRequired: true, requestExample: { a: 1 } }), {})).toEqual({ a: 1 });
    expect(buildGeneratedBody(def({ requestBodyRequired: true, requestExample: [1] }), {})).toEqual([1]);
    expect(buildGeneratedBody(def({ requestBodyRequired: true, requestExample: 'raw' }), {})).toBe('raw');
    expect(buildGeneratedBody(def({ requestBodyRequired: true }), {})).toEqual({});
  });

  it('returns undefined when the required flag changes between reads and the example is not an object', () => {
    let reads = 0;
    const flipping = def({ requestExample: 'raw' });
    Object.defineProperty(flipping, 'requestBodyRequired', {
      get: () => reads++ === 0
    });
    expect(buildGeneratedBody(flipping, {})).toBeUndefined();
  });
});

describe('registerGeneratedCommands runtime', () => {
  beforeEach(() => {
    mocks.apiCallCommand.mockClear();
    mocks.readApiOperation.mockReset();
    mocks.overrideDefinitions = undefined;
  });

  function register(definitions: GeneratedCommandDefinition[]): { program: Command; run: (...argv: string[]) => Promise<void> } {
    mocks.overrideDefinitions = definitions;
    const program = new Command();
    program.exitOverride();
    program.configureOutput({ writeOut: () => undefined, writeErr: () => undefined });
    const returned = registerGeneratedCommands(program, (handler) => async (...args: unknown[]) => {
      const command = args[args.length - 1] as Command;
      await handler({} as never, { args, options: command.opts(), command });
    });
    expect(returned).toBe(definitions);
    return { program, run: (...argv) => program.parseAsync(['node', 'wd', ...argv]).then(() => undefined) };
  }

  it('registers real generated commands from the bundled specs', () => {
    const program = new Command();
    const commands = registerGeneratedCommands(program, (handler) => async () => handler({} as never, {} as never));
    expect(program.commands.length).toBe(commands.length);
    expect(commands.length).toBeGreaterThan(50);
  });

  it('wires options, support flags, examples and dispatches to apiCallCommand', async () => {
    const { program, run } = register([
      def({
        examples: ['wd x:cmd --id 1'],
        requestContentTypes: ['application/json'],
        hasBinaryResponse: true,
        requestExample: { data: { attributes: {} } },
        bodyParamPath: ['data', 'attributes'],
        params: [
          param('id', { location: 'path', required: true, description: 'the id' }),
          param('limit', { type: 'number' }),
          param('flag', { location: 'body', type: 'boolean' }),
          param('title', { location: 'body' })
        ]
      })
    ]);

    await run('x:cmd', '--id', '1', '--limit', '5', '--flag', 'Yes', '--title', 'T');
    expect(mocks.apiCallCommand).toHaveBeenCalledWith(
      expect.anything(),
      'Op',
      expect.objectContaining({
        pathParamsJson: expect.stringContaining('"id": "1"'),
        queryJson: expect.stringContaining('"limit": 5'),
        bodyObject: { data: { attributes: { flag: true, title: 'T' } } },
        bodyJson: undefined,
        out: undefined
      })
    );

    const cmd = program.commands[0]!;
    const help = cmd.helpInformation();
    expect(help).toContain('the id');
    expect(help).toContain('--out <path>');
    expect(help).not.toContain('--body-json');
    expect(help).not.toContain('--headers-json');
    let helpText = '';
    cmd.configureOutput({ writeOut: (t) => { helpText += t; }, writeErr: () => undefined });
    cmd.outputHelp();
    expect(helpText).toContain('Examples:');
    expect(helpText).toContain('wd x:cmd --id 1');
  });

  it('shows body overrides when there are no structured body flags and honours them', async () => {
    const { program, run } = register([
      def({ requestBodyRequired: true, hasBinaryResponse: true, requestContentTypes: ['application/json'], params: [param('q')] })
    ]);
    expect(program.commands[0]!.helpInformation()).toContain('--body-json');

    await run('x:cmd', '--body-json', '{"a":1}', '--headers-json', '{"h":1}', '--out', 'f.bin', '--q', '');
    const [, , opts] = mocks.apiCallCommand.mock.calls[0] as unknown as [unknown, string, Record<string, unknown>];
    expect(opts).toMatchObject({ bodyJson: '{"a":1}', bodyObject: undefined, headersJson: '{"h":1}', out: 'f.bin', queryJson: undefined });
  });

  it('treats --body-file as a body override and skips body generation', async () => {
    const { run } = register([def({ requestBodyRequired: true, requestContentTypes: ['application/json'] })]);
    await run('x:cmd', '--body-file', 'b.json');
    const [, , opts] = mocks.apiCallCommand.mock.calls[0] as unknown as [unknown, string, Record<string, unknown>];
    expect(opts).toMatchObject({ bodyFile: 'b.json', bodyObject: undefined });
  });

  it('omits body options when the command takes no body and handles blank string options', async () => {
    const { program, run } = register([def()]);
    expect(program.commands[0]!.options.map((o) => o.long)).toEqual(['--headers-json']);
    await run('x:cmd', '--headers-json', '   ');
    const [, , opts] = mocks.apiCallCommand.mock.calls[0] as unknown as [unknown, string, Record<string, unknown>];
    expect(opts.headersJson).toBeUndefined();
  });

  it('validates number and boolean option values', async () => {
    const defs = () => [def({ params: [param('n', { type: 'number' }), param('b', { type: 'boolean' })] })];
    await expect(register(defs()).run('x:cmd', '--n', 'abc')).rejects.toThrow(/Invalid number/);
    await expect(register(defs()).run('x:cmd', '--b', 'maybe')).rejects.toThrow(/Invalid boolean/);
    for (const [input, expected] of [['true', true], ['1', true], ['y', true], ['FALSE', false], ['0', false], ['no', false], ['n', false]] as const) {
      mocks.apiCallCommand.mockClear();
      await register(defs()).run('x:cmd', '--b', input);
      const [, , opts] = mocks.apiCallCommand.mock.calls[0] as unknown as [unknown, string, Record<string, unknown>];
      expect(JSON.parse(opts.queryJson as string)).toEqual({ b: expected });
    }
  });

  it('enforces exclusive option groups', async () => {
    const group = (extra: Partial<GeneratedCommandParam> = {}) => [
      param('a', { exclusiveGroup: 'g', exclusiveRequired: true, ...extra }),
      param('b', { exclusiveGroup: 'g', exclusiveRequired: true, ...extra })
    ];
    await expect(register([def({ params: group() })]).run('x:cmd', '--a', '1', '--b', '2')).rejects.toThrow(CliError);
    await expect(register([def({ params: group() })]).run('x:cmd')).rejects.toThrow(/Provide one of --a, --b/);
    await register([def({ params: group() })]).run('x:cmd', '--b', '2');
    expect(mocks.apiCallCommand).toHaveBeenCalledTimes(1);

    mocks.apiCallCommand.mockClear();
    await register([def({ params: group({ exclusiveRequired: undefined }) })]).run('x:cmd');
    expect(mocks.apiCallCommand).toHaveBeenCalledTimes(1);
  });

  describe('custom link command', () => {
    const customLink = () =>
      def({
        commandName: 'links:create:custom-link',
        bodyParamPath: ['data', 'attributes'],
        requestExample: {
          data: { attributes: { input_fields: [{ field_name: 'Name', field_type: 'TEXT', is_name_field: true }] } }
        },
        params: [
          param('resource_id', { location: 'body' }),
          param('request_user_data', { location: 'body', type: 'boolean' }),
          param('allow_download', { location: 'body', type: 'boolean' })
        ]
      });

    it('checks the file DLP policy before creating an external link', async () => {
      mocks.readApiOperation.mockResolvedValue({ data: { attributes: { dlp_info: { dlp_top_level_actions: {} } } } });
      await register([customLink()]).run('links:create:custom-link', '--resource_id', 'file_1', '--allow_download', 'true');
      expect(mocks.readApiOperation).toHaveBeenCalledWith(
        expect.anything(),
        'File_Property',
        expect.objectContaining({ pathParamsJson: expect.stringContaining('file_1') })
      );
      expect(mocks.apiCallCommand).toHaveBeenCalledTimes(1);
    });

    it('does not send the request when the DLP policy restricts sharing', async () => {
      mocks.readApiOperation.mockResolvedValue({
        data: { attributes: { dlp_info: { dlp_top_level_actions: { can_restrict_share: true } } } }
      });
      await expect(
        register([customLink()]).run('links:create:custom-link', '--resource_id', 'file_1')
      ).rejects.toThrow(/restricts sharing/);
      expect(mocks.apiCallCommand).not.toHaveBeenCalled();
    });

    it('skips the DLP lookup for other commands or when no resource id is given', async () => {
      await register([customLink()]).run('links:create:custom-link', '--allow_download', 'true');
      await register([def({ params: [param('resource_id', { location: 'body' })], bodyParamPath: ['data'] })]).run('x:cmd', '--resource_id', 'f');
      expect(mocks.readApiOperation).not.toHaveBeenCalled();
    });
  });

  it('rejects a known flag consumed as the value of the previous option', async () => {
    const cmd = def({ params: [param('upload-id', { optionKey: 'uploadId' }), param('parent-id', { optionKey: 'parentId' })] });
    await expect(register([cmd]).run('x:cmd', '--upload-id', '--parent-id', 'abc')).rejects.toThrow(/missing value for option '--upload-id <value>'/);
    expect(mocks.apiCallCommand).not.toHaveBeenCalled();
  });

  it('still accepts values that merely start with a dash', async () => {
    await register([def({ params: [param('name')] })]).run('x:cmd', '--name', '-draft');
    expect(mocks.apiCallCommand).toHaveBeenCalledTimes(1);
  });

  it('uses fixed values instead of reading options', async () => {
    await register([def({ params: [param('kind', { fixedValue: 'folder' })] })]).run('x:cmd');
    const [, , opts] = mocks.apiCallCommand.mock.calls[0] as unknown as [unknown, string, Record<string, unknown>];
    expect(JSON.parse(opts.queryJson as string)).toEqual({ kind: 'folder' });
  });
});

describe('input_fields commands', () => {
  beforeEach(() => {
    mocks.apiCallCommand.mockClear();
    mocks.readApiOperation.mockClear();
  });

  function registerReal(): { program: Command; run: (...argv: string[]) => Promise<void> } {
    const program = new Command();
    program.exitOverride();
    program.configureOutput({ writeOut: () => undefined, writeErr: () => undefined });
    registerGeneratedCommands(program, (handler) => async (...args: unknown[]) => {
      const command = args[args.length - 1] as Command;
      await handler({} as never, { args, options: command.opts(), command });
    });
    return { program, run: (...argv) => program.parseAsync(['node', 'wd', ...argv]).then(() => undefined) };
  }

  it('shows --input-fields only for commands whose example uses that array', () => {
    const { program } = registerReal();
    const names = program.commands
      .filter((command) => command.options.some((option) => option.long === '--input-fields'))
      .map((command) => command.name())
      .sort();

    expect(names).toEqual([
      'collections:create:external',
      'collections:update:convert-external',
      'links:create:custom-link'
    ]);
    for (const name of ['collections:create:external', 'collections:update:convert-external', 'links:create:custom-link']) {
      const option = program.commands.find((command) => command.name() === name)?.options.find((item) => item.long === '--input-fields');
      expect(option?.mandatory).toBe(false);
      expect(option?.description).toContain('Pass as JSON');
    }
    const convert = program.commands.find((command) => command.name() === 'collections:update:convert-external')!;
    expect(convert.options.some((item) => item.long === '--request-user-data')).toBe(false);
  });

  it('sends the external collection input fields JSON the user types', async () => {
    const { run } = registerReal();
    const fields = [{ field_name: 'Email', field_type: 'EMAIL_ID' }];
    await run(
      'collections:create:external',
      '--parent-id', 'folder_1',
      '--collection-name', 'Event Leads'
    );
    const first = mocks.apiCallCommand.mock.calls[0] as unknown as [unknown, string, { bodyObject: { data: { attributes: Record<string, unknown> } } }];
    expect(first[1]).toBe('Create_collections');
    expect(first[2].bodyObject.data.attributes.input_fields).toBeUndefined();

    mocks.apiCallCommand.mockClear();
    await run(
      'collections:create:external',
      '--parent-id', 'folder_1',
      '--collection-name', 'Event Leads',
      '--input-fields', JSON.stringify(fields)
    );
    const second = mocks.apiCallCommand.mock.calls[0] as unknown as [unknown, string, { bodyObject: { data: { attributes: { input_fields: unknown } } } }];
    expect(second[2].bodyObject.data.attributes.input_fields).toEqual(fields);
  });

  it('sends the convert-external input fields JSON the user types', async () => {
    const { run } = registerReal();
    const fields = [{ field_name: 'Email', field_type: 'EMAIL_ID' }];
    await run(
      'collections:update:convert-external',
      '--collection-id', 'collection_1',
      '--input-fields', JSON.stringify(fields)
    );
    const call = mocks.apiCallCommand.mock.calls[0] as unknown as [unknown, string, { bodyObject: { data: { attributes: { input_fields: unknown; is_external: unknown; request_user_data: unknown } } } }];
    expect(call[2].bodyObject.data.attributes.is_external).toBe(true);
    expect(call[2].bodyObject.data.attributes.request_user_data).toBe(true);
    expect(call[2].bodyObject.data.attributes.input_fields).toEqual(fields);
  });

  it('sends the custom-link input fields JSON the user types', async () => {
    const { run } = registerReal();
    const fields = [{ field_name: 'Email', field_type: 'EMAIL_ID' }];
    await run(
      'links:create:custom-link',
      '--resource-id', 'file_1',
      '--link-name', 'notes',
      '--request-user-data', 'true',
      '--allow-download', 'true',
      '--role-id', '7',
      '--input-fields', JSON.stringify(fields)
    );
    const [, , options] = mocks.apiCallCommand.mock.calls[0] as unknown as [unknown, string, { bodyObject: { data: { attributes: { input_fields: unknown } } } }];
    expect(options.bodyObject.data.attributes.input_fields).toEqual(fields);
  });
});

describe('registerGeneratedCommands uncovered paths', () => {
  beforeEach(() => {
    mocks.apiCallCommand.mockClear();
    mocks.readApiOperation.mockReset();
    mocks.overrideDefinitions = undefined;
  });

  function registerDefs(definitions: GeneratedCommandDefinition[]): { program: Command; run: (...argv: string[]) => Promise<void> } {
    mocks.overrideDefinitions = definitions;
    const program = new Command();
    program.exitOverride();
    program.configureOutput({ writeOut: () => undefined, writeErr: () => undefined });
    registerGeneratedCommands(program, (handler) => async (...args: unknown[]) => {
      const command = args[args.length - 1] as Command;
      await handler({} as never, { args, options: command.opts(), command });
    });
    return { program, run: (...argv) => program.parseAsync(['node', 'wd', ...argv]).then(() => undefined) };
  }

  it('indents a JSON example under the option description in help output', () => {
    const { program } = registerDefs([
      def({
        params: [param('items', { type: 'json', description: 'Items.\nExample:\n{\n  "a": 1\n}' })]
      })
    ]);
    const help = program.commands[0]!.helpInformation();
    expect(help).toContain('Items.');
    expect(help).toMatch(/\n\s+Example:\n\s+\{\n\s+"a": 1\n\s+\}/);
  });

  it('parses json option values', async () => {
    const { run } = registerDefs([def({ params: [param('items', { type: 'json' })] })]);
    await run('x:cmd', '--items', '{"a":1}');
    expect(mocks.apiCallCommand).toHaveBeenCalledWith(
      expect.anything(),
      'Op',
      expect.objectContaining({ queryJson: expect.stringContaining('"a": 1') })
    );
  });

  it('nests body params under bodySubPath', async () => {
    const { run } = registerDefs([
      def({
        requestBodyRequired: true,
        requestContentTypes: ['application/json'],
        bodyParamPath: ['data', 'attributes'],
        requestExample: { data: { type: 't', attributes: {} } },
        params: [param('mode', { location: 'body', bodySubPath: ['settings', 'deep'] })]
      })
    ]);
    await run('x:cmd', '--mode', 'fast');
    expect(mocks.apiCallCommand).toHaveBeenCalledWith(
      expect.anything(),
      'Op',
      expect.objectContaining({
        bodyObject: { data: { type: 't', attributes: { settings: { deep: { mode: 'fast' } } } } }
      })
    );
  });

  it('rejects a flag-like value even when the command has no parent program', async () => {
    const { program } = registerDefs([
      def({ params: [param('upload-id', { optionKey: 'uploadId' }), param('parent-id', { optionKey: 'parentId' })] })
    ]);
    const command = program.commands[0]!;
    command.parent = null;
    await expect(command.parseAsync(['--upload-id', '--parent-id', 'abc'], { from: 'user' })).rejects.toThrow(
      /missing value for option '--upload-id <value>'/
    );
    expect(mocks.apiCallCommand).not.toHaveBeenCalled();
  });

  it('keeps the nested object but sets nothing when a body param has an empty name', async () => {
    const { run } = registerDefs([
      def({
        requestBodyRequired: true,
        requestContentTypes: ['application/json'],
        params: [param('', { location: 'body', bodySubPath: ['meta'], fixedValue: 'x' })]
      })
    ]);
    await run('x:cmd');
    expect(mocks.apiCallCommand).toHaveBeenCalledWith(
      expect.anything(),
      'Op',
      expect.objectContaining({ bodyObject: { meta: {} } })
    );
  });

  it('overwrites non-object nodes while nesting body params', () => {
    // setNested replaces a primitive/array intermediate; exercised via two params sharing a prefix
    return registerDefs([
      def({
        requestBodyRequired: true,
        requestContentTypes: ['application/json'],
        params: [
          param('a', { location: 'body', bodySubPath: ['x'] }),
          param('b', { location: 'body', bodySubPath: ['x'] })
        ]
      })
    ]).run('x:cmd', '--a', '1', '--b', '2').then(() => {
      expect(mocks.apiCallCommand).toHaveBeenCalledWith(
        expect.anything(),
        'Op',
        expect.objectContaining({ bodyObject: { x: { a: '1', b: '2' } } })
      );
    });
  });

  it('builds an array body with one entry per comma separated resource id', () => {
    const body = buildGeneratedBody(
      def({ arrayBody: true, requestExample: { data: [{ type: 'files' }] } }),
      { resource_id: 'a, b,,c', flag: true }
    );
    expect(body).toEqual({
      data: [
        { type: 'files', attributes: { resource_id: 'a', flag: true } },
        { type: 'files', attributes: { resource_id: 'b', flag: true } },
        { type: 'files', attributes: { resource_id: 'c', flag: true } }
      ]
    });
  });

  it('produces no entries when an array body has no resource id', () => {
    expect(buildGeneratedBody(def({ arrayBody: true }), { flag: true })).toEqual({ data: [] });
  });

  it('omits the type when the example has no sample entry', () => {
    expect(buildGeneratedBody(def({ arrayBody: true }), { resource_id: 'a' })).toEqual({
      data: [{ attributes: { resource_id: 'a' } }]
    });
  });
});
