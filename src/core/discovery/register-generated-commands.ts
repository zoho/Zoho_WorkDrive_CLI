import { Command, Help, Option } from 'commander';
import { apiCallCommand, readApiOperation } from '../commands/api.js';
import { parseJsonValue } from '../commands/json-args.js';
import { CliError, ExitCode } from '../errors.js';
import { safeJsonStringify } from '../output/formatter.js';
import { createEnvironment } from '../session.js';
import {
  buildGeneratedCommands,
  type GeneratedCommandDefinition,
  type GeneratedCommandParam
} from './command-generator.js';
import { confirmExternalLink, confirmSensitiveCommand, isExternalLinkCommand, readExternalLinkDlp } from './confirm-sensitive-command.js';
import { loadSpecRegistrySync } from './spec-registry.js';

type OptionType = 'string' | 'number' | 'boolean' | 'json';

interface ActionContext {
  args: unknown[];
  options: Record<string, unknown>;
  command: Command;
}

type Env = Awaited<ReturnType<typeof createEnvironment>>;

export function registerGeneratedCommands(
  program: Command,
  withEnv: (handler: (env: Env, context: ActionContext) => Promise<void>) => (...args: unknown[]) => Promise<void>
): GeneratedCommandDefinition[] {
  const registry = loadSpecRegistrySync();
  const commands = buildGeneratedCommands(registry);

  for (const definition of commands) {
    registerGeneratedCommand(program, definition, withEnv);
  }

  return commands;
}

function registerGeneratedCommand(
  program: Command,
  definition: GeneratedCommandDefinition,
  withEnv: (handler: (env: Env, context: ActionContext) => Promise<void>) => (...args: unknown[]) => Promise<void>
): void {
  const command = program.command(definition.commandName).description(definition.description);

  for (const param of definition.params) {
    addGeneratedOption(command, param);
  }

  addGeneratedSupportOptions(command, definition);
  command.configureHelp({ ...command.configureHelp(), formatItem: formatItemWithExample });

  if (definition.examples.length > 0) {
    command.addHelpText('after', `\nExamples:\n${definition.examples.map((example) => `  ${example}`).join('\n')}`);
  }

  command.action(withEnv(async (env, context) => {
    await runGeneratedCommand(env, definition, context.options);
  }));
}

function formatItemWithExample(this: Help, term: string, termWidth: number, description: string, helper: Help): string {
  const separator = '\nExample:\n';
  const at = description.indexOf(separator);
  if (at === -1) {
    return Help.prototype.formatItem.call(this, term, termWidth, description, helper);
  }

  const prose = Help.prototype.formatItem.call(this, term, termWidth, description.slice(0, at), helper);
  const indent = ' '.repeat(2 + termWidth + 2);
  const example = description.slice(at + separator.length).split('\n').map((line) => `${indent}${line}`);
  return [prose, `${indent}Example:`, ...example].join('\n');
}

function addGeneratedSupportOptions(command: Command, definition: GeneratedCommandDefinition): void {
  const bodyParams = definition.params.filter((param) => param.location === 'body');
  const hasStructuredBodyFlags = bodyParams.length > 0;
  const acceptsRequestBody = definition.requestContentTypes.length > 0 || definition.requestBodyRequired || hasStructuredBodyFlags;
  const shouldShowBodyOverrides = acceptsRequestBody && !hasStructuredBodyFlags;

  if (acceptsRequestBody) {
    const bodyJson = new Option('--body-json <json>', 'Override or supply the full request body as JSON');
    const bodyFile = new Option('--body-file <path>', 'Read the request body from a file (JSON auto-parsed when possible)');
    if (!shouldShowBodyOverrides) {
      bodyJson.hideHelp();
      bodyFile.hideHelp();
    }
    command.addOption(bodyJson);
    command.addOption(bodyFile);
  }

  const headersJson = new Option('--headers-json <json>', 'JSON object for extra request headers');
  headersJson.hideHelp();
  command.addOption(headersJson);

  if (definition.hasBinaryResponse) {
    command.addOption(new Option('--out <path>', 'Write the raw response body to a file'));
  }
}

function addGeneratedOption(command: Command, param: GeneratedCommandParam): void {
  if (param.fixedValue !== undefined) {
    return;
  }
  const description = param.description ?? `${param.location} parameter ${param.name}`;
  const option = new Option(`${param.flag} <value>`, description);
  if (param.required) {
    option.makeOptionMandatory(true);
  }

  const type = param.type as OptionType;
  const convert = type === 'number'
    ? parseNumber
    : type === 'boolean'
      ? parseBoolean
      : type === 'json'
        ? (raw: string) => parseJsonValue(raw, param.flag)
        : undefined;
  option.argParser((value: string) => {
    rejectFlagAsValue(command, param.flag, value);
    return convert ? convert(value) : value;
  });

  command.addOption(option);
}

// Commander lets `--a <value>` swallow the next token even when it is another flag
// (e.g. `--upload-id --parent-id xyz` sets upload-id to "--parent-id"). Reject that case.
function rejectFlagAsValue(command: Command, flag: string, value: string): void {
  if (!value.startsWith('-')) {
    return;
  }
  const known = [...command.options, ...(command.parent?.options ?? [])];
  const isKnownFlag = known.some((candidate) => candidate.long === value || candidate.short === value)
    || value === '--help' || value === '-h';
  if (isKnownFlag) {
    command.error(`error: missing value for option '${flag} <value>'.\n       Expected a value before '${value}'.`, {
      exitCode: ExitCode.UsageError,
      code: 'commander.optionMissingArgument'
    });
  }
}

async function runGeneratedCommand(
  env: Env,
  definition: GeneratedCommandDefinition,
  options: Record<string, unknown>
): Promise<void> {
  validateExclusiveGeneratedOptions(definition, options);
  await confirmSensitiveCommand(definition.commandName);

  const pathParams: Record<string, unknown> = {};
  const query: Record<string, unknown> = {};
  const bodyAttributes: Record<string, unknown> = {};

  for (const param of definition.params) {
    const value = param.fixedValue !== undefined ? param.fixedValue : readOptionValue(options, param.optionKey);
    if (value === undefined) {
      continue;
    }

    if (param.location === 'path') {
      pathParams[param.name] = value;
    } else if (param.location === 'query') {
      query[param.name] = value;
    } else if (param.bodySubPath && param.bodySubPath.length > 0) {
      setNested(bodyAttributes, [...param.bodySubPath, param.name], value);
    } else {
      bodyAttributes[param.name] = value;
    }
  }

  const bodyJson = readStringOption(options, 'bodyJson');
  const bodyObject = bodyJson || readStringOption(options, 'bodyFile')
    ? undefined
    : buildGeneratedBody(definition, bodyAttributes);

  await guardExternalLink(env, definition.commandName, bodyAttributes);

  await apiCallCommand(env, definition.operationId, {
    pathParamsJson: Object.keys(pathParams).length > 0 ? safeJsonStringify(pathParams) : undefined,
    queryJson: Object.keys(query).length > 0 ? safeJsonStringify(query) : undefined,
    headersJson: readStringOption(options, 'headersJson'),
    bodyJson,
    bodyObject,
    bodyFile: readStringOption(options, 'bodyFile'),
    out: readStringOption(options, 'out')
  });
}

async function guardExternalLink(
  env: Env,
  commandName: string,
  bodyAttributes: Record<string, unknown>
): Promise<void> {
  const resourceId = bodyAttributes.resource_id;
  if (!isExternalLinkCommand(commandName) || typeof resourceId !== 'string') {
    return;
  }

  const property = await readApiOperation(env, 'File_Property', {
    pathParamsJson: safeJsonStringify({ resource_id: resourceId })
  });
  await confirmExternalLink(commandName, readExternalLinkDlp(property), bodyAttributes.allow_download === true);
}

function validateExclusiveGeneratedOptions(
  definition: GeneratedCommandDefinition,
  options: Record<string, unknown>
): void {
  const groups = new Map<string, { required: boolean; flags: string[]; selected: string[] }>();

  for (const param of definition.params) {
    if (!param.exclusiveGroup) {
      continue;
    }

    const current = groups.get(param.exclusiveGroup) ?? {
      required: false,
      flags: [],
      selected: []
    };
    current.required = current.required || Boolean(param.exclusiveRequired);
    current.flags.push(param.flag);
    if (readOptionValue(options, param.optionKey) !== undefined) {
      current.selected.push(param.flag);
    }
    groups.set(param.exclusiveGroup, current);
  }

  for (const group of groups.values()) {
    if (group.selected.length > 1) {
      throw new CliError(
        `Use only one of ${group.flags.join(', ')}.`,
        ExitCode.UsageError
      );
    }

    if (group.required && group.selected.length === 0) {
      throw new CliError(
        `Provide one of ${group.flags.join(', ')}.`,
        ExitCode.UsageError
      );
    }
  }
}

export function buildGeneratedBody(
  definition: GeneratedCommandDefinition,
  bodyAttributes: Record<string, unknown>
): unknown {
  if (!definition.requestBodyRequired && Object.keys(bodyAttributes).length === 0) {
    return undefined;
  }

  if (definition.arrayBody && Object.keys(bodyAttributes).length > 0) {
    return buildArrayBody(definition, bodyAttributes);
  }

  if (Object.keys(bodyAttributes).length > 0) {
    const base = buildStructuralBodyShell(definition.requestExample, definition.bodyParamPath);
    mergeObjectAtPath(base, definition.bodyParamPath, bodyAttributes);
    return base;
  }

  const base = cloneJsonValue(definition.requestExample);
  if (base && typeof base === 'object' && !Array.isArray(base)) {
    return base;
  }

  if (definition.requestBodyRequired) {
    return definition.requestExample ?? {};
  }

  return undefined;
}

function buildArrayBody(definition: GeneratedCommandDefinition, bodyAttributes: Record<string, unknown>): unknown {
  const sample = (definition.requestExample as { data?: Array<{ type?: unknown }> } | undefined)?.data?.[0];
  const ids = String(bodyAttributes.resource_id ?? '').split(',').map((id) => id.trim()).filter(Boolean);
  return {
    data: ids.map((id) => ({
      ...(sample?.type === undefined ? {} : { type: sample.type }),
      attributes: { ...bodyAttributes, resource_id: id }
    }))
  };
}

function buildStructuralBodyShell(example: unknown, bodyParamPath: string[]): Record<string, unknown> {
  if (!example || typeof example !== 'object' || Array.isArray(example)) {
    const root: Record<string, unknown> = {};
    if (bodyParamPath.length > 0) {
      mergeObjectAtPath(root, bodyParamPath, {});
    }
    return root;
  }

  const shell = cloneJsonValue(example) as Record<string, unknown>;
  if (bodyParamPath.length === 0) {
    return {};
  }

  let current: Record<string, unknown> = shell;
  for (const segment of bodyParamPath.slice(0, -1)) {
    const next = current[segment];
    if (!next || typeof next !== 'object' || Array.isArray(next)) {
      current[segment] = {};
    }
    current = current[segment] as Record<string, unknown>;
  }

  const leaf = bodyParamPath[bodyParamPath.length - 1];
  if (leaf) {
    current[leaf] = {};
  }

  return shell;
}

function readOptionValue(options: Record<string, unknown>, optionKey: string): unknown {
  const value = options[optionKey];
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  return value;
}

function readStringOption(options: Record<string, unknown>, key: string): string | undefined {
  const value = options[key];
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

function setNested(target: Record<string, unknown>, path: string[], value: unknown): void {
  let current = target;
  for (const segment of path.slice(0, -1)) {
    const next = current[segment];
    if (!next || typeof next !== 'object' || Array.isArray(next)) {
      current[segment] = {};
    }
    current = current[segment] as Record<string, unknown>;
  }
  const leaf = path[path.length - 1];
  if (leaf) {
    current[leaf] = value;
  }
}

function cloneJsonValue<T>(value: T): T {
  if (value === undefined) {
    return value;
  }
  return JSON.parse(safeJsonStringify(value)) as T;
}

function mergeObjectAtPath(target: Record<string, unknown>, path: string[], value: Record<string, unknown>): void {
  if (path.length === 0) {
    Object.assign(target, value);
    return;
  }

  let current: Record<string, unknown> = target;
  for (const segment of path.slice(0, -1)) {
    const next = current[segment];
    if (!next || typeof next !== 'object' || Array.isArray(next)) {
      current[segment] = {};
    }
    current = current[segment] as Record<string, unknown>;
  }

  const leaf = path[path.length - 1];
  if (!leaf) {
    Object.assign(current, value);
    return;
  }
  const existing = current[leaf];
  if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
    current[leaf] = {
      ...(existing as Record<string, unknown>),
      ...value
    };
    return;
  }

  current[leaf] = value;
}

function parseNumber(value: string): number {
  const parsed = Number(value);
  if (Number.isNaN(parsed)) {
    throw new Error(`Invalid number: ${value}`);
  }
  return parsed;
}

function parseBoolean(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  if (['true', '1', 'yes', 'y'].includes(normalized)) return true;
  if (['false', '0', 'no', 'n'].includes(normalized)) return false;
  throw new Error(`Invalid boolean: ${value}`);
}
