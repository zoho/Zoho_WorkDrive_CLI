import { afterEach, describe, expect, it, vi } from 'vitest';
import { CliError } from '../../src/core/errors.js';
import { buildGeneratedCommands } from '../../src/core/discovery/command-generator.js';
import type { CliOverlayManifest } from '../../src/core/discovery/cli-overrides.js';
import { loadSpecRegistrySync, type SpecOperationRecord } from '../../src/core/discovery/spec-registry.js';

describe('OpenAPI command generator', () => {
  it('requires the link fields the server needs for download links', () => {
    const command = buildGeneratedCommands(loadSpecRegistrySync()).find((candidate) => candidate.commandName === 'links:create:download-link');

    expect(command?.params).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'resource_id', required: true }),
      expect.objectContaining({ name: 'link_name', required: true }),
      expect.objectContaining({ name: 'download_limit', required: false }),
      expect.objectContaining({ name: 'request_user_data', fixedValue: false }),
      expect.objectContaining({ name: 'allow_download', fixedValue: true }),
      expect.objectContaining({ name: 'link_type', fixedValue: 'download' })
    ]));
  });

  it('exposes required scalar fields and JSON array fields for data template commands', () => {
    const commands = buildGeneratedCommands(loadSpecRegistrySync());
    const find = (name: string) => commands.find((command) => command.commandName === name);

    expect(find('data-templates:create-custom-field')?.params).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'display_name', required: true }),
      expect.objectContaining({ name: 'type', required: true }),
      expect.objectContaining({ name: 'choices', type: 'json', required: false }),
      expect.objectContaining({ name: 'is_mandatory', bodySubPath: ['field_properties'] })
    ]));
    expect(find('data-templates:create:associate-resource')?.params).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'custom_data', type: 'json', required: true })
    ]));
    expect(find('data-templates:create:associate-multiple')).toMatchObject({
      arrayBody: true,
      params: expect.arrayContaining([
        expect.objectContaining({ name: 'resource_id', flag: '--resource-ids', required: true }),
        expect.objectContaining({ name: 'data_template_id', required: true }),
        expect.objectContaining({ name: 'custom_data', type: 'json', required: true })
      ])
    });
  });

  it('builds more commands than raw operations when oneOf variants are expanded', () => {
    const registry = loadSpecRegistrySync();
    const commands = buildGeneratedCommands(registry);

    expect(commands.length).toBeGreaterThan(registry.length);
    expect(commands.every((command) => command.commandName.includes(':'))).toBe(true);
  });

  it('expands sharing create oneOf variants into separate commands', () => {
    const commands = buildGeneratedCommands(loadSpecRegistrySync());
    const sharingCreate = commands.filter((command) =>
      command.operationId === 'Create_Files_Folders_Share'
    );

    expect(sharingCreate.map((command) => command.commandName)).toEqual([
      'sharing:create:publish',
      'sharing:create:share-everyone',
      'sharing:create:share-group',
      'sharing:create:share-personal',
      'sharing:create:share-team'
    ]);
  });

  it('expands sharing update oneOf variants into role and expiration commands', () => {
    const commands = buildGeneratedCommands(loadSpecRegistrySync());
    const sharingUpdate = commands.filter((command) =>
      command.operationId === 'Update_Files_Folders_Share'
    );

    expect(sharingUpdate.map((command) => command.commandName)).toEqual([
      'sharing:update-expiration',
      'sharing:update-role'
    ]);
  });

  it('applies overlay requiredness for common generated body flags', () => {
    const commands = buildGeneratedCommands(loadSpecRegistrySync());

    expect(commands.find((command) => command.commandName === 'sharing:update-role')).toMatchObject({
      params: expect.arrayContaining([
        expect.objectContaining({ name: 'permission_id', flag: '--share-id', required: true }),
        expect.objectContaining({ name: 'role_id', flag: '--role-id', required: true })
      ])
    });
    expect(commands.find((command) => command.commandName === 'sharing:create:share-personal')).toMatchObject({
      params: expect.arrayContaining([
        expect.objectContaining({ name: 'resource_id', flag: '--resource-id', required: true }),
        expect.objectContaining({ name: 'email_id', flag: '--email-id', required: true }),
        expect.objectContaining({ name: 'role_id', flag: '--role-id', required: true }),
        expect.objectContaining({ name: 'send_notification_mail', flag: '--send-notification-mail', required: true })
      ])
    });
    expect(commands.find((command) => command.commandName === 'files:create')).toMatchObject({
      params: expect.arrayContaining([
        expect.objectContaining({ name: 'name', flag: '--name', required: true }),
        expect.objectContaining({ name: 'parent_id', flag: '--parent-id', required: true })
      ])
    });
  });

  it('does not leave any required request body command without a required or hardcoded body field', () => {
    const commands = buildGeneratedCommands(loadSpecRegistrySync());
    const missingRequiredBodyFlags = commands.filter((command) => {
      if (!command.requestBodyRequired) {
        return false;
      }

      // Every body field of this PATCH is optional in the API; send only what is being changed.
      if (command.commandName === 'data-templates:update-custom-field') {
        return false;
      }

      const bodyParams = command.params.filter((param) => param.location === 'body');
      if (bodyParams.length === 0) {
        return false;
      }

      return !bodyParams.some((param) => param.required || param.fixedValue !== undefined);
    });

    expect(missingRequiredBodyFlags).toEqual([]);
  });

  it('supports nested attribute overlay matching for follow/unfollow variants', () => {
    const commands = buildGeneratedCommands(loadSpecRegistrySync());
    const followUpdates = commands.filter((command) =>
      command.operationId === 'Update_Multiple_Follow_Updates'
    );

    expect(followUpdates.map((command) => command.commandName)).toEqual([
      'follow-updates:follow',
      'follow-updates:unfollow'
    ]);
  });

  it('applies overlay-friendly groups, names, and flags while preserving OAS-derived params', () => {
    const commands = buildGeneratedCommands(loadSpecRegistrySync());

    expect(commands.find((command) => command.operationId === 'Get_File_List')).toMatchObject({
      commandName: 'files:list',
      examples: ['workdrive --profile default files:list --folder-id "<folderId>"'],
      params: expect.arrayContaining([
        expect.objectContaining({ flag: '--folder-id', location: 'path' })
      ])
    });
    expect(commands.find((command) => command.operationId === 'Fetch_Files_Folders')).toMatchObject({
      commandName: 'files:get',
      params: expect.arrayContaining([
        expect.objectContaining({ flag: '--resource-id', location: 'path' })
      ])
    });
    expect(commands.find((command) => command.operationId === 'Create_Folder')).toMatchObject({
      commandName: 'files:create',
      params: expect.arrayContaining([
        expect.objectContaining({ flag: '--name', location: 'body' }),
        expect.objectContaining({ flag: '--parent-id', location: 'body' })
      ])
    });
    expect(commands.find((command) => command.operationId === 'Get_Collaboration_Info')).toMatchObject({
      commandName: 'sharing:get',
      params: expect.arrayContaining([
        expect.objectContaining({ name: 'permission_id', flag: '--share-id', location: 'path' })
      ])
    });
    expect(commands.find((command) => command.operationId === 'Create_External_Share' && command.commandName === 'links:create:custom-link')).toMatchObject({
      params: expect.arrayContaining([
        expect.objectContaining({ name: 'resource_id', flag: '--resource-id', location: 'body' }),
        expect.objectContaining({ name: 'input_fields', flag: '--input-fields', location: 'body', type: 'json' })
      ])
    });
    expect(commands.find((command) => command.operationId === 'Get_Label')).toMatchObject({
      commandName: 'labels:get'
    });
    expect(commands.find((command) => command.operationId === 'Add_Resource_Labels')).toMatchObject({
      commandName: 'labels:add-resource'
    });
    expect(commands.find((command) => command.operationId === 'Get_Labels')).toMatchObject({
      commandName: 'labels:list'
    });
    expect(commands.find((command) => command.operationId === 'Create_Label')).toMatchObject({
      commandName: 'labels:create',
      params: expect.arrayContaining([
        expect.objectContaining({ flag: '--name', location: 'body' }),
        expect.objectContaining({ flag: '--user-id', location: 'body' })
      ])
    });
    expect(commands.find((command) => command.operationId === 'Get_Start_Token')).toMatchObject({
      commandName: 'changes:start-token'
    });
    expect(commands.find((command) => command.operationId === 'Fetch_Library_Permissions')).toMatchObject({
      commandName: 'templates:permissions'
    });
    expect(commands.find((command) => command.operationId === 'Get_Team_Info')).toMatchObject({
      commandName: 'teams:info'
    });
    expect(commands.find((command) => command.operationId === 'Get_All_Teams_Of_User')).toMatchObject({
      commandName: 'users:teams',
      params: expect.arrayContaining([
        expect.objectContaining({ name: 'zuid', flag: '--user-id', location: 'path' })
      ])
    });
    expect(commands.find((command) => command.operationId === 'Get_Team_Folder_Files')).toMatchObject({
      commandName: 'teamfolders:files'
    });
    expect(commands.find((command) => command.operationId === 'Search_Records')).toMatchObject({
      commandName: 'search:records',
      params: expect.arrayContaining([
        expect.objectContaining({ name: 'search[all]', flag: '--search-all', location: 'query' }),
        expect.objectContaining({ name: 'search[name]', flag: '--search-name', location: 'query' }),
        expect.objectContaining({ name: 'search[content]', flag: '--search-content', location: 'query' })
      ])
    });
    expect(commands.find((command) => command.operationId === 'Download_Server_File_Version')).toMatchObject({
      commandName: 'versions:download',
      params: expect.arrayContaining([
        expect.objectContaining({ name: 'version', flag: '--version-number', location: 'query' })
      ])
    });
    expect(commands.find((command) => command.operationId === 'Download_Server_File')).toMatchObject({
      commandName: 'files:download',
      params: expect.arrayContaining([
        expect.objectContaining({ name: 'version', flag: '--version-number', location: 'query' })
      ])
    });
  });

  it('assigns explicit friendly names to remaining oneOf-heavy namespaces', () => {
    const commands = buildGeneratedCommands(loadSpecRegistrySync());

    expect(commands.filter((command) => command.operationId === 'Create_collections').map((command) => command.commandName)).toEqual([
      'collections:create:external',
      'collections:create:internal'
    ]);
    expect(commands.filter((command) => command.operationId === 'Update_collections').map((command) => command.commandName)).toEqual([
      'collections:update:convert-external',
      'collections:update:convert-internal',
      'collections:update:disable',
      'collections:update:enable',
      'collections:update:settings'
    ]);
    expect(commands.find((command) => command.commandName === 'collections:update:convert-external')?.params).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'is_external', fixedValue: true }),
        expect.objectContaining({ name: 'request_user_data', fixedValue: true }),
        expect.objectContaining({ name: 'input_fields', flag: '--input-fields', type: 'json' })
      ])
    );
    expect(commands.find((command) => command.commandName === 'collections:create:external')?.params).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'input_fields', flag: '--input-fields', type: 'json' })
      ])
    );
    expect(commands.find((command) => command.commandName === 'collections:update:convert-internal')?.params).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'is_external', fixedValue: false })])
    );
    expect(commands.filter((command) => command.operationId === 'Create_Comments').map((command) => command.commandName)).toEqual([
      'comments:create-comment',
      'comments:create-reply'
    ]);
    expect(commands.filter((command) => command.operationId === 'Update_Comments').map((command) => command.commandName)).toEqual([
      'comments:update:edit',
      'comments:update:reopen',
      'comments:update:resolve'
    ]);
    expect(commands.filter((command) => command.operationId === 'Update_users').map((command) => command.commandName)).toEqual([
      'team-members:suspend',
      'team-members:transfer-and-delete',
      'team-members:update-role'
    ]);
  });

  it('falls back to raw OAS-derived names when overlay is disabled', () => {
    const commands = buildGeneratedCommands(loadSpecRegistrySync(), { overlay: false });

    expect(commands.find((command) => command.operationId === 'Get_Collaboration_Info')).toMatchObject({
      commandName: 'file-folder-sharing:get'
    });
    expect(commands.find((command) => command.operationId === 'Get_File_List')).toMatchObject({
      commandName: 'folders:list'
    });
  });

  it('fails fast when overlay introduces duplicate final command names', () => {
    const registry = loadSpecRegistrySync();
    const overlay: CliOverlayManifest = {
      tags: {},
      operations: {
        Get_Collaboration_Info: { group: 'sharing', command: 'dup' },
        Delete_Permission: { group: 'sharing', command: 'dup' }
      }
    };

    expect(() => buildGeneratedCommands(registry, { overlay })).toThrowError(CliError);
  });
});

function makeOp(overrides: Partial<SpecOperationRecord> = {}): SpecOperationRecord {
  return {
    operationId: 'Archive_Thing',
    method: 'POST',
    path: '/api/v1/things',
    tags: ['Things'],
    parameters: [],
    requestBodyRequired: false,
    requestContentTypes: [],
    requestBodyPath: [],
    requestBodyAttributes: [],
    requestVariants: [],
    responseStatuses: [],
    responseContentTypes: [],
    hasBinaryResponse: false,
    scopes: [],
    sourceFile: 'x.json',
    ...overrides
  };
}

const noOverlay = { overlay: false } as const;

function nameOf(overrides: Partial<SpecOperationRecord>): string {
  const [command] = buildGeneratedCommands([makeOp(overrides)], noOverlay);
  return command!.commandName;
}

describe('command name derivation (synthetic operations)', () => {
  it('derives the topic prefix from tag, path or falls back to api', () => {
    expect(nameOf({ tags: ['My Tag'] })).toBe('my-tag:archive-thing');
    expect(nameOf({ tags: [], path: '/api/v1/{id}/widgets/{wid}' })).toBe('widgets:archive-thing');
    expect(nameOf({ tags: [], path: '/api/v1/{id}' })).toBe('api:archive-thing');
    expect(nameOf({ tags: ['!!!'] })).toBe(':archive-thing'.replace(':archive-thing', ':archive-thing'));
  });

  it('classifies list operations', () => {
    expect(nameOf({ operationId: 'Anything', summary: 'List the things' })).toMatch(/^things:list/);
    expect(nameOf({ operationId: 'Get_Things_List' })).toBe('things:list-things-list');
    expect(nameOf({ operationId: 'Things_list' })).toMatch(/^things:list/);
    expect(nameOf({ operationId: 'List_Things' })).toMatch(/^things:list/);
    expect(nameOf({ operationId: 'Get_List_Of_Things' })).toBe('things:list-of-things');
    expect(nameOf({ operationId: 'Fetch_get_all_things' })).toMatch(/^things:list/);
    expect(nameOf({ operationId: 'X', summary: 'Items inside a folder' })).toMatch(/^things:list/);
    expect(nameOf({ operationId: 'X', summary: 'Items inside a specified folder' })).toMatch(/^things:list/);
    expect(nameOf({ operationId: 'X', summary: 'Stuff inside', path: '/a/{id}/files' })).toMatch(/^things:list/);
    expect(nameOf({ operationId: 'X', summary: 'Stuff', path: '/a/{id}/files' })).toMatch(/^things:(x|list)/);
  });

  it('classifies verbs from the operation id', () => {
    expect(nameOf({ operationId: 'Create_Thing' })).toBe('things:create');
    expect(nameOf({ operationId: 'Update_Thing' })).toBe('things:update');
    expect(nameOf({ operationId: 'Delete_Thing' })).toBe('things:delete');
    expect(nameOf({ operationId: 'Download_Thing' })).toBe('things:download');
    expect(nameOf({ operationId: 'Upload_Thing' })).toBe('things:upload');
    expect(nameOf({ operationId: 'Team_Info' })).toBe('things:get');
    expect(nameOf({ operationId: 'Archive_Thing' })).toBe('things:archive-thing');
  });

  it('classifies get_/fetch_ reads', () => {
    expect(nameOf({ operationId: 'Get_Thing', summary: 'Fetch all of them' })).toBe('things:list-thing');
    expect(nameOf({ operationId: 'Get_Thing', description: 'Returns a list of things' })).toBe('things:list-thing');
    expect(nameOf({ operationId: 'Get_Members', summary: 'Members' })).toBe('things:list-members');
    expect(nameOf({ operationId: 'Get_Members', summary: 'Members info' })).toBe('things:get:members-info');
    expect(nameOf({ operationId: 'Get_Label' })).toBe('things:get');
    expect(nameOf({ operationId: 'Get_Widget_Info' })).toBe('things:get');
    expect(nameOf({ operationId: 'Get_Widget_Setting' })).toBe('things:get');
    expect(nameOf({ operationId: 'Get_Widget', summary: 'Get a widget' })).toBe('things:get');
    expect(nameOf({ operationId: 'Get_Widget', summary: 'Get widget list' })).toBe('things:get');
    expect(nameOf({ operationId: 'Fetch_Widget', summary: 'Widget things info' })).toBe('things:get');
    expect(nameOf({ operationId: 'Get_Widget', summary: 'Widget details' })).toBe('things:get:widget-details');
    expect(nameOf({ operationId: 'Get_Get' })).toBe('things:get');
  });

  it('derives variant suffixes from discriminators, unique fields, titles and summaries', () => {
    const variants = (examples: unknown[]) => examples.map((example) => ({ example }));
    const op = (ov: Partial<SpecOperationRecord>) =>
      buildGeneratedCommands([makeOp({ operationId: 'Update_Thing', ...ov })], noOverlay).map((c) => c.commandName);

    expect(
      op({ requestVariants: variants([{ data: { type: 'a', id: '1', ref: 'x' } }, { data: { type: 'b', id: '2', ref: 'y' } }]) })
    ).toEqual(['things:update:a', 'things:update:b']);

    // opaque values / ids are not useful discriminators; falls back to unique fields
    const attr = (name: string) => ({ name, required: false });
    expect(
      op({
        requestVariants: [
          { example: { data: { k: '' } }, bodyAttributes: [attr('alpha'), attr('common')] },
          { example: { data: { k: 'http://x' } }, bodyAttributes: [attr('beta'), attr('common')] }
        ]
      })
    ).toEqual(['things:update:alpha', 'things:update:beta']);

    // discriminator slug empty -> falls through to unique fields; suffix equals action -> undefined
    expect(
      op({
        requestVariants: [
          { example: { v: '!!!' }, bodyAttributes: [attr('update')] },
          { example: { v: '???' }, bodyAttributes: [attr('other')] }
        ]
      })
    ).toEqual(['things:update:default', 'things:update:other']);

    // no unique fields at all
    expect(
      op({
        requestVariants: [
          { bodyAttributes: [attr('common')] },
          { bodyAttributes: [attr('common')] },
          {}
        ]
      })
    ).toEqual(['things:update:default', 'things:update:variant-2', 'things:update:variant-3']);

    // boolean, null and scalar-root discriminators
    expect(op({ requestVariants: variants([{ flag: true }, { flag: false }]) })).toEqual([
      'things:update:false',
      'things:update:true'
    ]);
    expect(op({ requestVariants: variants([{ k: null }, { k: 'a' }]) })).toEqual([
      'things:update:a',
      'things:update:default'
    ]);
    expect(op({ requestVariants: variants(['a', 'b']) })).toEqual([
      'things:update:default',
      'things:update:variant-2'
    ]);
    expect(op({ requestVariants: variants([{ item_id: 'a' }, { item_id: 'b' }]) })).toEqual([
      'things:update:default',
      'things:update:variant-2'
    ]);
    expect(
      op({ requestVariants: variants([{ n: 1, 'x': { y: 1 } }, { n: 2 }]) })
    ).toEqual(['things:update:1', 'things:update:2']);
    expect(
      op({ requestVariants: variants([{ t: 'abcdefghijklmnopqrstuvwxyz' }, { t: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' }]) })
    ).toEqual(['things:update:default', 'things:update:variant-2']);
    expect(op({ requestVariants: variants([{ a: 'x@y' }, { a: 'p@q' }]) })).toEqual([
      'things:update:default',
      'things:update:variant-2'
    ]);
    expect(op({ requestVariants: variants([{ a: 'alpha' }, { a: 'alpha' }]) })).toEqual([
      'things:update:default',
      'things:update:variant-2'
    ]);

    // titles
    expect(
      op({ requestVariants: [{ title: 'Big Change' }, { example: { data: { title: ' Small Change ' } } }] })
    ).toEqual(['things:update:big-change', 'things:update:small-change']);
    expect(
      op({ requestVariants: [{ title: '!!!' }, { example: { data: { title: '   ' } } }] })
    ).toEqual(['things:update:default', 'things:update:variant-2']);

    // summaries
    const sum = (summary: string, extra: Partial<SpecOperationRecord> = {}) =>
      buildGeneratedCommands([makeOp({ operationId: 'Update_Thing', summary, ...extra })], noOverlay)[0]!.commandName;
    expect(sum('Update')).toBe('things:update');
    expect(sum('Create')).toBe('things:update');
    expect(sum('!!!')).toBe('things:update');
    expect(sum('Update-it')).toBe('things:update');
    expect(sum('Update-it-now')).toBe('things:update-it-now');
    expect(sum('Rename everything')).toBe('things:update:rename-everything');
    const get = (summary: string, operationId: string) =>
      buildGeneratedCommands([makeOp({ operationId, summary })], noOverlay)[0]!.commandName;
    expect(get('Get the value', 'Get_Widget')).toBe('things:get');
    expect(get('Fetch it', 'Fetch_Widget')).toBe('things:get');
    expect(get('Fetch it', 'Fetch_Things')).toBe('things:get');
    expect(get('Totally different', 'Fetch_Widget')).toBe('things:get');
    expect(get('List things', 'X')).toBe('things:list');
    expect(get('Delete', 'Delete_Z')).toBe('things:delete');
  });

  it('derives list suffixes from get_ operation ids', () => {
    expect(nameOf({ operationId: 'Get_File_List' })).toBe('things:list');
    expect(nameOf({ operationId: 'Get_Labels', summary: 'List labels' })).toBe('things:list');
    expect(nameOf({ operationId: 'Get_Team_Users', summary: 'List users' })).toBe('things:list-team-users');
  });

  it('suffix prefixed with the action avoids repetition and duplicates get numbered', () => {
    expect(nameOf({ operationId: 'Update_Thing', summary: 'Update thing now please' })).toBe('things:update-thing-now-please');
    const names = buildGeneratedCommands(
      [makeOp({ operationId: 'A_1' }), makeOp({ operationId: 'A_1' }), makeOp({ operationId: 'A_1' })],
      noOverlay
    ).map((c) => c.commandName);
    expect(names).toEqual(['things:a-1', 'things:a-1-2', 'things:a-1-3']);
  });

  it('builds descriptions from title, summary, description or operation id', () => {
    const desc = (ov: Partial<SpecOperationRecord>) => buildGeneratedCommands([makeOp(ov)], noOverlay)[0]!.description;
    expect(desc({ requestVariants: [{ title: 'Variant title' }] })).toBe('Variant title');
    expect(desc({ summary: 'Sum' })).toBe('Sum');
    expect(desc({ description: 'Desc' })).toBe('Desc');
    expect(desc({})).toBe('Archive_Thing');
  });
});

describe('generated params (synthetic operations)', () => {
  const paramsOf = (ov: Partial<SpecOperationRecord>) => buildGeneratedCommands([makeOp(ov)], noOverlay)[0]!.params;

  it('maps parameter locations and types', () => {
    const params = paramsOf({
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'integer' } },
        { name: 'X-Hdr', in: 'header', schema: { type: 'boolean' } },
        { name: 'num', in: 'query', schema: { type: 'number' }, description: 'd' },
        { name: 'plain', in: 'query' }
      ]
    });
    expect(params).toMatchObject([
      { name: 'id', location: 'path', required: true, type: 'number' },
      { name: 'X-Hdr', location: 'query', required: false, type: 'boolean', flag: '--x-hdr', optionKey: 'xHdr' },
      { name: 'num', type: 'number', description: 'd' },
      { name: 'plain', type: 'string' }
    ]);
  });

  it('expands alternative query params and ignores malformed brackets', () => {
    const params = paramsOf({
      parameters: [
        { name: 'search[all|name]', in: 'query', description: ' Find. ', schema: { type: 'string' } },
        { name: 'q[a|b]', in: 'query' },
        { name: '[a|b]', in: 'query' },
        { name: 'one[a]', in: 'query' },
        { name: 'open[a|b', in: 'query' },
        { name: ' [a|b]', in: 'query' },
        { name: 'p[a|b]', in: 'path' }
      ]
    });
    expect(params.filter((p) => p.exclusiveGroup).map((p) => [p.name, p.flag, p.description])).toEqual([
      ['search[all]', '--search-all', 'Find. Sends query as search[all].'],
      ['search[name]', '--search-name', 'Find. Sends query as search[name].'],
      ['q[a]', '--q-a', 'query parameter q[a]'],
      ['q[b]', '--q-b', 'query parameter q[b]']
    ]);
    expect(params.filter((p) => !p.exclusiveGroup).map((p) => p.name)).toEqual([
      '[a|b]',
      'one[a]',
      'open[a|b',
      'p[a|b]'
    ]);
  });

  it('merges schema and example body params, deduping by flag', () => {
    const params = paramsOf({
      requestBodyPath: ['data', 'attributes'],
      requestBodyAttributes: [
        { name: 'name', required: true, type: 'string' },
        { name: 'count', required: false, type: 'integer' },
        { name: 'flag', required: false, type: 'boolean' }
      ],
      requestExample: {
        data: { attributes: { name: 'x', extra: 'y', n: 3, b: true, obj: { z: 1 }, arr: [1] } }
      }
    });
    expect(params.map((p) => [p.name, p.type, p.required])).toEqual([
      ['name', 'string', true],
      ['count', 'number', false],
      ['flag', 'boolean', false],
      ['extra', 'string', false],
      ['n', 'number', false],
      ['b', 'boolean', false]
    ]);
    expect(paramsOf({ requestBodyPath: ['data'], requestExample: { data: [1] } })).toEqual([]);
    expect(paramsOf({ requestBodyPath: ['data'], requestExample: 'str' })).toEqual([]);
    expect(paramsOf({ requestBodyPath: ['a', 'b'], requestExample: { a: [] } })).toEqual([]);
    expect(paramsOf({ requestBodyPath: ['a'], requestExample: { a: null } })).toEqual([]);
  });

  it('marks a lone body param required when the body is required', () => {
    const one = paramsOf({ requestBodyRequired: true, requestBodyAttributes: [{ name: 'only', required: false }] });
    expect(one[0]?.required).toBe(true);
    const unnamed = paramsOf({ requestBodyRequired: true, requestBodyAttributes: [{ name: '', required: false }] });
    expect(unnamed[0]?.required).toBe(false);
    const many = paramsOf({
      requestBodyRequired: true,
      requestBodyAttributes: [{ name: 'a', required: false }, { name: 'b', required: false }]
    });
    expect(many.some((p) => p.required)).toBe(false);
    const already = paramsOf({
      requestBodyRequired: true,
      requestBodyAttributes: [{ name: 'a', required: true }]
    });
    expect(already[0]?.required).toBe(true);
    const notRequired = paramsOf({ requestBodyAttributes: [{ name: 'a', required: false }] });
    expect(notRequired[0]?.required).toBe(false);
  });
});

describe('overlay handling (synthetic operations)', () => {
  const build = (ops: SpecOperationRecord[], overlay: CliOverlayManifest) =>
    buildGeneratedCommands(ops, { overlay });

  it('applies group, command, description, examples and param overrides', () => {
    const [command] = build(
      [
        makeOp({
          operationId: 'Op_A',
          requestBodyAttributes: [{ name: 'a_field', required: false, description: 'orig' }],
          parameters: [{ name: 'pid', in: 'path', required: true }]
        })
      ],
      {
        tags: { Things: 'tagged' },
        operations: {
          Op_A: {
            group: 'grp',
            command: 'go',
            description: 'Op description',
            examples: ['ex1'],
            params: {
              a_field: { flag: '--renamed', description: 'new', required: true },
              pid: {}
            }
          }
        }
      }
    );
    expect(command).toMatchObject({
      commandName: 'grp:go',
      description: 'Op description',
      examples: ['ex1']
    });
    expect(command?.params.find((p) => p.name === 'a_field')).toMatchObject({
      flag: '--renamed',
      optionKey: 'renamed',
      description: 'new',
      required: true
    });
    expect(command?.params.find((p) => p.name === 'pid')).toMatchObject({ flag: '--pid', required: true });

    const [tagged] = build([makeOp({ operationId: 'Op_B' })], { tags: { Things: 'tagged' }, operations: {} });
    expect(tagged?.commandName.startsWith('tagged:')).toBe(true);
  });

  it('keeps param details when override fields are omitted', () => {
    const [command] = build(
      [makeOp({ operationId: 'Op_A', requestBodyAttributes: [{ name: 'f', required: true, description: 'orig' }] })],
      { tags: {}, operations: { Op_A: { params: { f: {} } } } }
    );
    expect(command?.params[0]).toMatchObject({ description: 'orig', required: true, flag: '--f' });
  });

  it('matches variant overrides by title', () => {
    const op = makeOp({ operationId: 'Op_V', requestVariants: [{ title: 'First Variant' }, { title: 'Second' }] });
    const result = build([op], {
      tags: {},
      operations: {
        Op_V: {
          group: 'g',
          variants: [
            { command: 'by-title', description: 'T', examples: ['e'], match: { titleEquals: 'First Variant' } },
            { command: 'by-includes', match: { titleIncludes: 'SECOND' } }
          ]
        }
      }
    });
    expect(result.map((c) => c.commandName)).toEqual(['g:by-includes', 'g:by-title']);
    expect(result.find((c) => c.commandName === 'g:by-title')).toMatchObject({ description: 'T', examples: ['e'] });
  });

  it('matches variant overrides by attribute names, array data and attribute values', () => {
    const attr = (name: string) => ({ name, required: false });
    const op = makeOp({
      operationId: 'Op_V',
      requestVariants: [
        { bodyAttributes: [attr('kind')], example: { data: { attributes: { kind: 'one', nested: { k: 1 } } } } },
        { bodyAttributes: [attr('other')], example: { data: [{ attributes: { kind: 'two' } }] } }
      ]
    });
    const result = build([op], {
      tags: {},
      operations: {
        Op_V: {
          group: 'g',
          variants: [
            { command: 'first', match: { attributeNames: ['kind'], attributeEquals: { 'nested.k': 1 } }, params: { kind: { flag: '--kk' } } },
            { command: 'second', match: { dataIsArray: true, attributeEquals: { kind: 'two' } } }
          ]
        }
      }
    });
    expect(result.map((c) => c.commandName)).toEqual(['g:first', 'g:second']);
    expect(result[0]?.params.find((p) => p.name === 'kind')?.flag).toBe('--kk');
  });

  it('matches attribute values in direct attributes and tolerates missing attributes', () => {
    const op = makeOp({
      operationId: 'Op_V',
      requestVariants: [
        { example: { attributes: { kind: 'three' } } },
        { example: { data: [{ nothing: 1 }] } },
        { example: { data: { attributes: [1] } } }
      ]
    });
    const result = build([op], {
      tags: {},
      operations: { Op_V: { group: 'g', variants: [{ command: 'by-eq', match: { attributeEquals: { kind: 'three' } } }] } }
    });
    expect(result.map((c) => c.commandName)).toContain('g:by-eq');
  });

  it('throws on ambiguous, unmatched and unknown overlay references', () => {
    const op = makeOp({
      operationId: 'Op_V',
      requestVariants: [{ title: 'A' }, { title: 'B' }],
      requestBodyAttributes: [{ name: 'f', required: false }]
    });
    expect(() =>
      buildGeneratedCommands([op], {
        overlay: { tags: {}, operations: { Op_V: { variants: [{ command: 'x' }, { command: 'y' }] } } }
      })
    ).toThrow(/matched multiple variant overrides/);
    expect(() =>
      buildGeneratedCommands([op], {
        overlay: { tags: {}, operations: { Op_V: { variants: [{ command: 'x', match: { titleEquals: 'ZZZ' } }] } } }
      })
    ).toThrow(/unmatched variant override/);
    expect(() =>
      buildGeneratedCommands([op], { overlay: { tags: {}, operations: { Nope: {} } } })
    ).toThrow(/unknown operationId 'Nope'/);
    expect(() =>
      buildGeneratedCommands([op], { overlay: { tags: {}, operations: { Op_V: { params: { zzz: {} } } } } })
    ).toThrow(/unknown parameter\/body field 'zzz'/);
    expect(() =>
      buildGeneratedCommands([op], {
        overlay: {
          tags: {},
          operations: {
            Op_V: { variants: [{ command: 'x', match: { titleEquals: 'A' }, params: { zzz: {} } }, { command: 'y', match: { titleEquals: 'B' } }] }
          }
        }
      })
    ).toThrow(/variant for 'Op_V' references unknown parameter/);
  });

  it('allows operation param overrides that reference variant body attributes', () => {
    const op = makeOp({
      operationId: 'Op_V',
      requestVariants: [{ title: 'A', bodyAttributes: [{ name: 'va', required: false }] }]
    });
    expect(() =>
      buildGeneratedCommands([op], { overlay: { tags: {}, operations: { Op_V: { params: { va: {} } } } } })
    ).not.toThrow();
  });
});

describe('normalized generated namespaces', () => {
  it('maps normalized operation groups to friendly command names', () => {
    const commands = buildGeneratedCommands(loadSpecRegistrySync());

    expect(commands.find((command) => command.operationId === 'Update_Multiple_Follow_Updates' && command.commandName === 'follow-updates:follow')).toBeDefined();
    expect(commands.find((command) => command.operationId === 'Update_Multiple_Follow_Updates' && command.commandName === 'follow-updates:unfollow')).toBeDefined();
    expect(commands.find((command) => command.operationId === 'Get_Start_Token')).toMatchObject({
      commandName: 'changes:start-token'
    });
    expect(commands.find((command) => command.operationId === 'My_Folder_Files')).toMatchObject({
      commandName: 'private-space:files'
    });
    expect(commands.find((command) => command.operationId === 'Favorite_Files')).toMatchObject({
      commandName: 'member-files:favorites'
    });
    expect(commands.find((command) => command.operationId === 'Fetch_Library_Permissions')).toMatchObject({
      commandName: 'templates:permissions'
    });
    expect(commands.find((command) => command.operationId === 'Get_Team_Folder_Files')).toMatchObject({
      commandName: 'teamfolders:files'
    });
    expect(commands.find((command) => command.operationId === 'Get_Workflow_Instance')).toMatchObject({
      commandName: 'workflows:instance'
    });
  });
});

// These cover defensive fallbacks (`?? ''`, `?? []`, re-validated example objects) that real
// OpenAPI input can never trigger, by making the underlying builtins/inputs misbehave.
afterEach(() => {
  vi.restoreAllMocks();
});

describe('command generator defensive fallbacks', () => {
  it('treats a missing last path token as empty when classifying reads', () => {
    vi.spyOn(Array.prototype, 'at').mockReturnValue(undefined);
    const [command] = buildGeneratedCommands([makeOp({ operationId: 'Get_Team_Users' })], noOverlay);
    expect(command!.commandName).toContain(':');
  });

  it('rejects variant discriminators whose path has no leaf', () => {
    vi.spyOn(Array.prototype, 'at').mockReturnValue(undefined);
    const commands = buildGeneratedCommands(
      [
        makeOp({
          requestVariants: [
            { title: 'A', example: { kind: 'a' } },
            { title: 'B', example: { kind: 'b' } }
          ]
        })
      ],
      noOverlay
    );
    expect(commands.length).toBeGreaterThan(0);
  });

  it('handles an empty key iterator for the first variant example', () => {
    const realKeys = Map.prototype.keys;
    let first = true;
    vi.spyOn(Map.prototype, 'keys').mockImplementation(function (this: Map<unknown, unknown>) {
      if (first) {
        first = false;
        return undefined as unknown as ReturnType<typeof realKeys>;
      }
      return realKeys.call(this);
    });
    const commands = buildGeneratedCommands(
      [
        makeOp({
          requestVariants: [
            { title: 'A', example: { kind: 'a' } },
            { title: 'B', example: { kind: 'b' } }
          ]
        })
      ],
      noOverlay
    );
    expect(commands.length).toBeGreaterThan(0);
  });

  it('falls back when an example attributes object stops being an object', () => {
    let reads = 0;
    const example = {
      get attributes() {
        return ++reads === 1 ? { name: 'x' } : 5;
      }
    };
    const commands = buildGeneratedCommands(
      [makeOp({ requestVariants: [{ title: 'A', example }, { title: 'B', example: { attributes: { other: 1 } } }] })],
      noOverlay
    );
    expect(commands.length).toBeGreaterThan(0);
    expect(reads).toBeGreaterThan(1);
  });
});

describe('JSON attribute help text', () => {
  function descriptionFor(example: string | undefined): string | undefined {
    const [command] = buildGeneratedCommands([
      makeOp({
        requestBodyPath: ['data', 'attributes'],
        requestBodyAttributes: [{ name: 'items', required: false, type: 'json', description: 'Items.', example }]
      })
    ], noOverlay);
    return command!.params.find((entry) => entry.name === 'items')?.description;
  }

  it('pretty prints a valid JSON example', () => {
    expect(descriptionFor('{"a":1}')).toBe('Items. Pass as JSON (array or object).\nExample:\n{\n  "a": 1\n}');
  });

  it('keeps a trimmed copy of an example that is not valid JSON', () => {
    expect(descriptionFor('  not json  ')).toBe('Items. Pass as JSON (array or object).\nExample:\nnot json');
  });

  it('omits the example section when the spec has none', () => {
    expect(descriptionFor(undefined)).toBe('Items. Pass as JSON (array or object).');
  });
});
