import { CliError, ExitCode } from '../errors.js';
import {
  type CliOverlayManifest,
  loadCliOverlay,
  type CliOverlayOperationOverride,
  type CliOverlayParamOverride,
  type CliOverlayVariantOverride
} from './cli-overrides.js';
import { type RequestBodyAttributeSchema, type SpecOperationRecord } from './spec-registry.js';

export type GeneratedParamLocation = 'path' | 'query' | 'body';

export interface GeneratedCommandParam {
  name: string;
  flag: string;
  optionKey: string;
  location: GeneratedParamLocation;
  required: boolean;
  type: 'string' | 'number' | 'boolean' | 'json';
  bodySubPath?: string[] | undefined;
  description?: string | undefined;
  exclusiveGroup?: string | undefined;
  exclusiveRequired?: boolean | undefined;
  fixedValue?: string | number | boolean | undefined;
}

export interface GeneratedCommandDefinition {
  commandName: string;
  operationId: string;
  variantIndex?: number | undefined;
  description: string;
  examples: string[];
  params: GeneratedCommandParam[];
  bodyParamPath: string[];
  /** Request body is `data: [...]`; one item is built per comma-separated resource_id. */
  arrayBody?: boolean | undefined;
  requestContentTypes: string[];
  requestBodyRequired: boolean;
  requestExample?: unknown;
  responseContentTypes: string[];
  hasBinaryResponse: boolean;
}

export interface BuildGeneratedCommandsOptions {
  overlay?: CliOverlayManifest | false | undefined;
}

export function buildGeneratedCommands(
  registry: SpecOperationRecord[],
  options: BuildGeneratedCommandsOptions = {}
): GeneratedCommandDefinition[] {
  const commands: GeneratedCommandDefinition[] = [];
  const usedNames = new Set<string>();
  const overlay = options.overlay === false ? { tags: {}, operations: {} } : (options.overlay ?? loadCliOverlay());
  const seenOperationIds = new Set<string>();

  for (const operation of registry) {
    seenOperationIds.add(operation.operationId);
    const operationOverlay = overlay.operations[operation.operationId];
    validateOperationParamOverrides(operation.operationId, operationOverlay, operation);
    const variants = operation.requestVariants.length > 0
      ? operation.requestVariants
      : [{ title: undefined, example: operation.requestExample, bodyPath: operation.requestBodyPath, bodyAttributes: operation.requestBodyAttributes }];
    const variantSuffixes = deriveVariantSuffixes(operation, variants);
    const matchedVariantOverrides = new Set<number>();

    for (const [variantIndex, variant] of variants.entries()) {
      const baseAction = deriveActionName(operation);
      const suffix = variantSuffixes[variantIndex];
      const prefix = operationOverlay?.group
        ?? overlay.tags[operation.tags[0] ?? '']
        ?? deriveTopicPrefix(operation);
      const variantOverlay = operationOverlay?.variants
        ? findMatchingVariantOverride(operation.operationId, operationOverlay.variants, variant)
        : undefined;
      if (variantOverlay?.index !== undefined) {
        matchedVariantOverrides.add(variantOverlay.index);
      }
      const overlayCommand = variantOverlay?.override.command ?? operationOverlay?.command;
      const hasFriendlyOverride = Boolean(overlayCommand) || Boolean(operationOverlay?.group);
      const commandName = ensureUniqueCommandName(
        usedNames,
        overlayCommand
          ? `${prefix}:${overlayCommand}`
          : buildCommandName(prefix, baseAction, suffix, operation.operationId, variantIndex, variants.length),
        hasFriendlyOverride
      );
      const bodyPath = variant.bodyPath ?? operation.requestBodyPath;

      const paramOverrides = {
        ...(operationOverlay?.params ?? {}),
        ...(variantOverlay?.override.params ?? {})
      };
      const rawBodyParams = dedupeParams([
        ...extractBodyParamsFromSchemas(variant.bodyAttributes ?? operation.requestBodyAttributes),
        ...extractBodyParamsFromExample(variant.example ?? operation.requestExample, bodyPath),
        ...(variantOverlay?.override.fixedBodyParams ?? []).map(toFixedBodyParam)
      ]);
      const rawParams = dedupeParams([
        ...operation.parameters.flatMap((parameter) => toGeneratedParams(parameter)),
        ...rawBodyParams
      ]);
      validateVariantParamOverrides(operation.operationId, variantOverlay?.override, rawParams);
      const params = inferImplicitRequiredParams(
        rawParams.map((param) => applyParamOverride(param, paramOverrides[param.name])),
        operation.requestBodyRequired
      );

      commands.push({
        commandName,
        operationId: operation.operationId,
        variantIndex: operation.requestVariants.length > 0 ? variantIndex : undefined,
        description: variantOverlay?.override.description ?? operationOverlay?.description ?? buildDescription(operation, variant.title),
        examples: variantOverlay?.override.examples ?? operationOverlay?.examples ?? [],
        params,
        bodyParamPath: bodyPath,
        ...(Array.isArray(readNested(variant.example ?? operation.requestExample, ['data'])) ? { arrayBody: true } : {}),
        requestContentTypes: operation.requestContentTypes,
        requestBodyRequired: operation.requestBodyRequired,
        requestExample: variant.example ?? operation.requestExample,
        responseContentTypes: operation.responseContentTypes,
        hasBinaryResponse: operation.hasBinaryResponse
      });
    }

    validateOverlayVariantMatches(operation.operationId, operationOverlay, matchedVariantOverrides);
  }

  if (options.overlay !== false) {
    validateOverlayOperationIds(overlay, seenOperationIds);
  }

  return commands.sort((left, right) => left.commandName.localeCompare(right.commandName));
}

function deriveTopicPrefix(operation: SpecOperationRecord): string {
  const firstTag = operation.tags[0];
  if (firstTag) {
    return slugify(firstTag);
  }

  const pathSegment = operation.path
    .split('/')
    .find((segment) => segment && !segment.startsWith('{') && segment !== 'api' && segment !== 'v1');
  if (pathSegment) {
    return slugify(pathSegment);
  }

  return 'api';
}

function deriveActionName(operation: SpecOperationRecord): string {
  const operationId = operation.operationId;
  const normalized = operationId.toLowerCase();
  const summary = (operation.summary ?? operation.description ?? '').toLowerCase();

  if (isListOperation(normalized, summary, operation.path)) {
    return 'list';
  }

  if (normalized.startsWith('create_')) {
    return 'create';
  }
  if (normalized.startsWith('update_')) {
    return 'update';
  }
  if (normalized.startsWith('delete_')) {
    return 'delete';
  }
  if (normalized.includes('download')) {
    return 'download';
  }
  if (normalized.includes('upload')) {
    return 'upload';
  }

  if (normalized.startsWith('get_') || normalized.startsWith('fetch_')) {
    const remainder = slugify(operationId.slice(normalized.startsWith('get_') ? 4 : 6));
    const description = (operation.description ?? '').toLowerCase();
    if (isCollectionRead(remainder, summary, description)) {
      return 'list';
    }
    if (isSingletonRead(remainder, summary)) {
      return 'get';
    }

    const shortened = shortenAction(remainder);
    if (shortened === remainder || shortened === 'get') {
      return 'get';
    }
    return shortened;
  }

  return shortenAction(slugify(operationId));
}

function isListOperation(operationId: string, summary: string, path: string): boolean {
  if (/^list\b/.test(summary)) {
    return true;
  }
  if (operationId.includes('_list_') || operationId.endsWith('_list') || operationId.startsWith('list_')) {
    return true;
  }
  if (operationId.includes('list_of') || operationId.includes('get_all_')) {
    return true;
  }
  if (summary.includes('inside a folder') || summary.includes('inside a specified folder')) {
    return true;
  }
  if (/\/\{[^}]+\}\/[^/{][^/]*$/.test(path) && summary.includes('inside')) {
    return true;
  }

  return false;
}

function isCollectionRead(remainder: string, summary: string, description: string): boolean {
  const text = `${summary} ${description}`.trim();
  if (text.includes('all ') || text.includes('list of') || text.includes('fetches all')) {
    return true;
  }

  const lastToken = remainder.split('-').at(-1) ?? '';
  if (['users', 'groups', 'members'].includes(lastToken) && lastToken.endsWith('s')) {
    return !text.includes(' info');
  }

  return false;
}

function isSingletonRead(remainder: string, summary: string): boolean {
  if (summary.includes(' info') || summary.endsWith('info')) {
    return true;
  }
  if (remainder === 'label' || remainder.endsWith('-info') || remainder.endsWith('-setting')) {
    return true;
  }
  if (summary.startsWith('get ') && !summary.includes(' list')) {
    return true;
  }

  return false;
}

function shortenAction(action: string): string {
  if (action.endsWith('-info')) {
    return 'get';
  }
  return action;
}

function deriveVariantSuffixes(
  operation: SpecOperationRecord,
  variants: Array<{
    title?: string | undefined;
    example?: unknown;
    bodyPath?: string[] | undefined;
    bodyAttributes?: RequestBodyAttributeSchema[] | undefined;
  }>
): Array<string | undefined> {
  const action = deriveActionName(operation);
  const useVariantDiscriminators = variants.length > 1;
  const discriminatorPath = useVariantDiscriminators ? findVariantDiscriminatorPath(variants) : undefined;
  const discriminatorValues = discriminatorPath
    ? variants.map((variant) => slugifyScalar(readNested(variant.example, discriminatorPath)))
    : [];

  return variants.map((variant, variantIndex) => {
    if (useVariantDiscriminators) {
      const fromDiscriminator = discriminatorValues[variantIndex];
      if (fromDiscriminator) {
        return fromDiscriminator;
      }

      const fromUniqueFields = deriveVariantFieldSuffix(variant, variants, action);
      if (fromUniqueFields) {
        return fromUniqueFields;
      }
    }

    const fromOperationId = deriveListSuffixFromOperationId(operation.operationId, action);
    if (fromOperationId) {
      return fromOperationId;
    }

    const title = variant.title ?? extractVariantTitleFromExample(variant.example);
    if (title) {
      const slug = slugify(title);
      if (slug !== '') {
        return slug;
      }
    }

    if (operation.summary) {
      const fromSummary = summaryTitleToSuffix(operation.summary, action, operation.operationId);
      if (fromSummary) {
        return fromSummary;
      }
    }

    return variantIndex > 0 ? `variant-${variantIndex + 1}` : undefined;
  });
}

function deriveListSuffixFromOperationId(operationId: string, action: string): string | undefined {
  const normalized = operationId.toLowerCase();
  if (action !== 'list' || !normalized.startsWith('get_')) {
    return undefined;
  }

  const remainder = slugify(operationId.slice(4));
  if (remainder === 'file-list' || remainder === 'labels') {
    return undefined;
  }

  return remainder;
}

function summaryTitleToSuffix(summary: string, action: string, operationId: string): string | undefined {
  const slug = slugify(summary);
  if (slug === '' || slug === 'create' || slug === 'update' || slug === 'delete' || slug === 'get' || slug === 'list') {
    return undefined;
  }
  if (slug === action) {
    return undefined;
  }
  if ((action === 'get' || action === 'list') && (slug.startsWith(`${action}-`) || slug.startsWith('get-'))) {
    return undefined;
  }
  if (slug.startsWith(`${action}-`)) {
    const remainder = slug.slice(action.length + 1);
    if (!remainder.includes('-')) {
      return undefined;
    }
  }
  if (operationId.toLowerCase().startsWith('fetch_') && action === 'get') {
    return undefined;
  }

  return slug;
}

function buildCommandName(
  prefix: string,
  action: string,
  suffix: string | undefined,
  operationId: string,
  variantIndex: number,
  variantCount: number
): string {
  if (suffix?.startsWith(`${action}-`)) {
    return `${prefix}:${suffix}`;
  }

  if (action === 'list') {
    return suffix ? `${prefix}:list-${suffix}` : `${prefix}:list`;
  }

  if (action === 'get' && !suffix) {
    return `${prefix}:get`;
  }

  const parts = [prefix, action];
  if (suffix && !(variantCount === 1 && suffix === action)) {
    parts.push(suffix);
  } else if (variantCount > 1 && variantIndex === 0 && !suffix) {
    parts.push('default');
  }

  const candidate = parts.filter(Boolean).join(':');
  if (candidate.includes(':')) {
    return candidate;
  }

  return `${prefix}:${slugify(operationId)}`;
}

function ensureUniqueCommandName(usedNames: Set<string>, candidate: string, strict = false): string {
  if (!usedNames.has(candidate)) {
    usedNames.add(candidate);
    return candidate;
  }

  if (strict) {
    throw new CliError(`CLI overlay produced a duplicate command name '${candidate}'.`, ExitCode.ApiError);
  }

  let index = 2;
  while (usedNames.has(`${candidate}-${index}`)) {
    index += 1;
  }

  const unique = `${candidate}-${index}`;
  usedNames.add(unique);
  return unique;
}

function buildDescription(operation: SpecOperationRecord, variantTitle: string | undefined): string {
  if (variantTitle) {
    return variantTitle;
  }

  return operation.summary ?? operation.description ?? operation.operationId;
}

function toGeneratedParams(parameter: SpecOperationRecord['parameters'][number]): GeneratedCommandParam[] {
  const location = parameter.in === 'path' || parameter.in === 'query' ? parameter.in : 'query';
  const alternatives = expandAlternativeQueryParam(parameter, location);
  if (alternatives) {
    return alternatives;
  }

  const flag = toFlag(parameter.name);
  return [{
    name: parameter.name,
    flag,
    optionKey: toOptionKey(flag),
    location,
    required: Boolean(parameter.required),
    type: schemaTypeToCliType(parameter.schema?.type),
    description: parameter.description
  }];
}

function expandAlternativeQueryParam(
  parameter: SpecOperationRecord['parameters'][number],
  location: GeneratedParamLocation
): GeneratedCommandParam[] | undefined {
  if (location !== 'query') {
    return undefined;
  }

  const openBracket = parameter.name.indexOf('[');
  const closeBracket = parameter.name.endsWith(']') ? parameter.name.length - 1 : -1;
  if (openBracket <= 0 || closeBracket <= openBracket + 1) {
    return undefined;
  }

  const prefix = parameter.name.slice(0, openBracket).trim();
  const variants = parameter.name
    .slice(openBracket + 1, closeBracket)
    .split('|')
    .map((value) => value.trim())
    .filter(Boolean);
  if (prefix === '' || variants.length < 2) {
    return undefined;
  }

  const exclusiveGroup = `${location}:${parameter.name}`;
  return variants.map((variant) => {
    const queryName = `${prefix}[${variant}]`;
    const flag = `--${slugify(prefix)}-${slugify(variant)}`;
    return {
      name: queryName,
      flag,
      optionKey: toOptionKey(flag),
      location,
      required: false,
      type: schemaTypeToCliType(parameter.schema?.type),
      description: buildAlternativeQueryDescription(parameter.description, queryName),
      exclusiveGroup,
      exclusiveRequired: true
    };
  });
}

function buildAlternativeQueryDescription(description: string | undefined, queryName: string): string {
  const trimmed = description?.trim();
  if (!trimmed) {
    return `query parameter ${queryName}`;
  }

  return `${trimmed} Sends query as ${queryName}.`;
}

function toFixedBodyParam(fixed: { name: string; value: string | number | boolean }): GeneratedCommandParam {
  const flag = toFlag(fixed.name);
  return {
    name: fixed.name,
    flag,
    optionKey: toOptionKey(flag),
    location: 'body',
    required: false,
    type: 'string',
    fixedValue: fixed.value
  };
}

function dedupeParams(params: GeneratedCommandParam[]): GeneratedCommandParam[] {
  const seen = new Set<string>();
  const result: GeneratedCommandParam[] = [];

  for (const param of params) {
    if (seen.has(param.flag)) {
      continue;
    }
    seen.add(param.flag);
    result.push(param);
  }

  return result;
}

function extractBodyParamsFromSchemas(attributes: RequestBodyAttributeSchema[]): GeneratedCommandParam[] {
  return attributes.map((attribute) => {
    const flag = toFlag(attribute.name);
    return {
      name: attribute.name,
      flag,
      optionKey: toOptionKey(flag),
      location: 'body' as const,
      required: attribute.required,
      type: schemaTypeToCliType(attribute.type),
      ...(attribute.subPath ? { bodySubPath: attribute.subPath } : {}),
      description: attribute.type === 'json' ? describeJsonAttribute(attribute.description, attribute.example) : attribute.description
    };
  });
}

function extractBodyParamsFromExample(example: unknown, bodyPath: string[]): GeneratedCommandParam[] {
  const attributes = readNested(example, bodyPath);
  if (!attributes || typeof attributes !== 'object' || Array.isArray(attributes)) {
    return [];
  }

  return Object.entries(attributes as Record<string, unknown>)
    .filter(([, value]) => isCliScalarValue(value))
    .map(([name, value]) => {
      const flag = toFlag(name);
      return {
        name,
        flag,
        optionKey: toOptionKey(flag),
        location: 'body' as const,
        required: false,
        type: inferCliType(value),
        description: undefined
      };
    });
}

function isCliScalarValue(value: unknown): boolean {
  return ['string', 'number', 'boolean'].includes(typeof value);
}

function describeJsonAttribute(description: string | undefined, example: string | undefined): string {
  const base = `${description ?? 'JSON value'} Pass as JSON (array or object).`;
  return example ? `${base}\nExample:\n${formatJsonExample(example)}` : base;
}

// One indented key per line keeps help output aligned; a single long unbroken line cannot be wrapped.
function formatJsonExample(text: string): string {
  let pretty: string;
  try {
    pretty = JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    pretty = text.trim();
  }
  return pretty;
}

function schemaTypeToCliType(type: string | undefined): 'string' | 'number' | 'boolean' | 'json' {
  if (type === 'json') {
    return 'json';
  }
  if (type === 'integer' || type === 'number') {
    return 'number';
  }
  if (type === 'boolean') {
    return 'boolean';
  }
  return 'string';
}

function inferCliType(value: unknown): 'string' | 'number' | 'boolean' {
  if (typeof value === 'boolean') {
    return 'boolean';
  }
  if (typeof value === 'number') {
    return 'number';
  }
  return 'string';
}

function toFlag(name: string): string {
  return `--${slugify(name)}`;
}

function toOptionKey(flag: string): string {
  const normalized = flag.replace(/^--/, '');
  return normalized.replace(/-([a-z0-9])/g, (_match, char: string) => char.toUpperCase());
}

function slugify(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();
}

function findVariantDiscriminatorPath(
  variants: Array<{ example?: unknown; bodyPath?: string[] | undefined }>
): string[] | undefined {
  const flattened = variants.map((variant) => flattenScalarLeaves(variant.example));
  const sharedPaths = new Set(flattened[0]?.keys() ?? []);
  for (const current of flattened.slice(1)) {
    for (const path of [...sharedPaths]) {
      if (!current.has(path)) {
        sharedPaths.delete(path);
      }
    }
  }

  const candidates = [...sharedPaths]
    .map((path) => ({
      path,
      values: flattened.map((current) => current.get(path))
    }))
    .filter(({ values }) => {
      const unique = new Set(values.map((value) => JSON.stringify(value)));
      return unique.size === variants.length;
    })
    .filter(({ path, values }) => isUsefulVariantDiscriminator(path, values))
    .sort((left, right) => {
      const leftDepth = left.path.split('.').length;
      const rightDepth = right.path.split('.').length;
      return rightDepth - leftDepth;
    });

  const best = candidates[0];
  return best ? best.path.split('.') : undefined;
}

function deriveVariantFieldSuffix(
  variant: { bodyAttributes?: RequestBodyAttributeSchema[] | undefined },
  variants: Array<{ bodyAttributes?: RequestBodyAttributeSchema[] | undefined }>,
  action: string
): string | undefined {
  const currentNames = new Set((variant.bodyAttributes ?? []).map((attribute) => attribute.name));
  const otherNames = new Set(
    variants
      .filter((candidate) => candidate !== variant)
      .flatMap((candidate) => candidate.bodyAttributes ?? [])
      .map((attribute) => attribute.name)
  );
  const unique = [...currentNames].filter((name) => !otherNames.has(name)).sort();
  if (unique.length === 0) {
    return undefined;
  }

  const suffix = unique.map((name) => slugify(name)).join('-');
  if (suffix === '' || suffix === action) {
    return undefined;
  }

  return suffix;
}

function extractVariantTitleFromExample(example: unknown): string | undefined {
  const candidate = readNested(example, ['data', 'title']);
  return typeof candidate === 'string' && candidate.trim() !== '' ? candidate.trim() : undefined;
}

function flattenScalarLeaves(value: unknown, path: string[] = [], result = new Map<string, unknown>()): Map<string, unknown> {
  if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
    result.set(path.join('.'), value);
    return result;
  }

  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return result;
  }

  for (const [key, current] of Object.entries(value as Record<string, unknown>)) {
    flattenScalarLeaves(current, [...path, key], result);
  }

  return result;
}

function slugifyScalar(value: unknown): string | undefined {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    const slug = slugify(String(value));
    return slug === '' ? undefined : slug;
  }

  return undefined;
}

function isUsefulVariantDiscriminator(path: string, values: unknown[]): boolean {
  const leaf = path.split('.').at(-1)?.toLowerCase() ?? '';
  if (leaf === '' || leaf === 'id' || leaf.endsWith('_id')) {
    return false;
  }

  return values.every((value) => !looksLikeOpaqueExampleValue(value));
}

function looksLikeOpaqueExampleValue(value: unknown): boolean {
  if (typeof value !== 'string') {
    return false;
  }

  const trimmed = value.trim();
  if (trimmed === '') {
    return true;
  }
  if (trimmed.includes('://') || trimmed.includes('@')) {
    return true;
  }
  if (trimmed.length >= 20 && /^[a-z0-9_-]+$/i.test(trimmed)) {
    return true;
  }

  return false;
}

function applyParamOverride(param: GeneratedCommandParam, override: CliOverlayParamOverride | undefined): GeneratedCommandParam {
  if (!override) {
    return param;
  }

  const flag = override.flag ?? param.flag;
  const fixedValue = override.value;
  return {
    ...param,
    flag,
    optionKey: toOptionKey(flag),
    description: override.description ?? param.description,
    required: fixedValue === undefined ? (override.required ?? param.required) : false,
    ...(fixedValue === undefined ? {} : { fixedValue })
  };
}

function inferImplicitRequiredParams(
  params: GeneratedCommandParam[],
  requestBodyRequired: boolean
): GeneratedCommandParam[] {
  if (!requestBodyRequired) {
    return params;
  }

  const bodyParams = params.filter((param) => param.location === 'body' && param.fixedValue === undefined);
  if (bodyParams.length !== 1 || bodyParams[0]?.type === 'json') {
    return params;
  }

  if (bodyParams.some((param) => param.required)) {
    return params;
  }

  const requiredBodyName = bodyParams[0]?.name;
  if (!requiredBodyName) {
    return params;
  }

  return params.map((param) =>
    param.location === 'body' && param.name === requiredBodyName
      ? { ...param, required: true }
      : param
  );
}

function findMatchingVariantOverride(
  operationId: string,
  overrides: CliOverlayVariantOverride[],
  variant: {
    title?: string | undefined;
    example?: unknown;
    bodyAttributes?: RequestBodyAttributeSchema[] | undefined;
  }
): { index: number; override: CliOverlayVariantOverride } | undefined {
  const matches = overrides
    .map((override, index) => ({ index, override }))
    .filter(({ override }) => matchesVariantOverride(variant, override));

  if (matches.length > 1) {
    throw new CliError(`CLI overlay for '${operationId}' matched multiple variant overrides for the same request shape.`, ExitCode.ApiError);
  }

  return matches[0];
}

function matchesVariantOverride(
  variant: {
    title?: string | undefined;
    example?: unknown;
    bodyAttributes?: RequestBodyAttributeSchema[] | undefined;
  },
  override: CliOverlayVariantOverride
): boolean {
  if (!override.match) {
    return true;
  }

  const title = variant.title ?? extractVariantTitleFromExample(variant.example) ?? '';
  if (override.match.titleEquals && title !== override.match.titleEquals) {
    return false;
  }
  if (override.match.titleIncludes && !title.toLowerCase().includes(override.match.titleIncludes.toLowerCase())) {
    return false;
  }
  if (override.match.dataIsArray !== undefined) {
    const data = readNested(variant.example, ['data']);
    if (Array.isArray(data) !== override.match.dataIsArray) {
      return false;
    }
  }

  const attributeNames = collectVariantAttributeNames(variant);
  if (override.match.attributeNames && !override.match.attributeNames.every((name) => attributeNames.has(name))) {
    return false;
  }

  if (override.match.attributeEquals) {
    for (const [name, expected] of Object.entries(override.match.attributeEquals)) {
      const actual = findAttributeValueInExample(variant.example, name);
      if (actual !== expected) {
        return false;
      }
    }
  }

  return true;
}

function findAttributePath(example: unknown): string[] | undefined {
  if (!example || typeof example !== 'object' || Array.isArray(example)) {
    return undefined;
  }

  const candidates = [
    ['data', 'attributes'],
    ['attributes']
  ];
  for (const path of candidates) {
    const value = readNested(example, path);
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return path;
    }
  }
  return undefined;
}

function collectVariantAttributeNames(
  variant: {
    example?: unknown;
    bodyAttributes?: RequestBodyAttributeSchema[] | undefined;
  }
): Set<string> {
  const names = new Set((variant.bodyAttributes ?? []).map((attribute) => attribute.name));
  const directAttributes = findAttributesObjectInExample(variant.example);
  if (directAttributes) {
    for (const name of Object.keys(directAttributes)) {
      names.add(name);
    }
  }
  return names;
}

function findAttributeValueInExample(example: unknown, name: string): unknown {
  const attributes = findAttributesObjectInExample(example);
  if (!attributes) {
    return undefined;
  }

  if (!name.includes('.')) {
    return attributes[name];
  }

  return readNested(attributes, name.split('.'));
}

function findAttributesObjectInExample(example: unknown): Record<string, unknown> | undefined {
  const directPath = findAttributePath(example);
  if (directPath) {
    const value = readNested(example, directPath);
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  }

  const data = readNested(example, ['data']);
  if (Array.isArray(data)) {
    const first = data[0];
    const value = readNested(first, ['attributes']);
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  }

  return undefined;
}

function validateOverlayVariantMatches(
  operationId: string,
  operationOverlay: CliOverlayOperationOverride | undefined,
  matchedVariantOverrides: Set<number>
): void {
  if (!operationOverlay?.variants) {
    return;
  }

  for (const [index, override] of operationOverlay.variants.entries()) {
    if (!matchedVariantOverrides.has(index)) {
      throw new CliError(
        `CLI overlay for '${operationId}' has an unmatched variant override for command '${override.command}'.`,
        ExitCode.ApiError
      );
    }
  }
}

function validateOverlayOperationIds(
  overlay: ReturnType<typeof loadCliOverlay>,
  seenOperationIds: Set<string>
): void {
  for (const operationId of Object.keys(overlay.operations)) {
    if (!seenOperationIds.has(operationId)) {
      throw new CliError(`CLI overlay references unknown operationId '${operationId}'.`, ExitCode.ApiError);
    }
  }
}

function validateOperationParamOverrides(
  operationId: string,
  operationOverlay: CliOverlayOperationOverride | undefined,
  operation: SpecOperationRecord
): void {
  if (!operationOverlay?.params) {
    return;
  }

  const allowed = new Set<string>(operation.parameters.map((parameter) => parameter.name));
  for (const attribute of operation.requestBodyAttributes) {
    allowed.add(attribute.name);
  }
  for (const variant of operation.requestVariants) {
    for (const attribute of variant.bodyAttributes ?? []) {
      allowed.add(attribute.name);
    }
  }

  for (const name of Object.keys(operationOverlay.params)) {
    if (!allowed.has(name)) {
      throw new CliError(
        `CLI overlay for '${operationId}' references unknown parameter/body field '${name}'.`,
        ExitCode.ApiError
      );
    }
  }
}

function validateVariantParamOverrides(
  operationId: string,
  variantOverride: CliOverlayVariantOverride | undefined,
  params: GeneratedCommandParam[]
): void {
  if (!variantOverride?.params) {
    return;
  }

  const allowed = new Set(params.map((param) => param.name));
  for (const name of Object.keys(variantOverride.params)) {
    if (!allowed.has(name)) {
      throw new CliError(
        `CLI overlay variant for '${operationId}' references unknown parameter/body field '${name}'.`,
        ExitCode.ApiError
      );
    }
  }
}

function readNested(value: unknown, path: string[]): unknown {
  let current: unknown = value;
  for (const segment of path) {
    if (!current || typeof current !== 'object' || Array.isArray(current)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}
