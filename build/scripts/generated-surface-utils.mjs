import fs from 'node:fs';
import path from 'node:path';

export const LEGACY_LIKE_TOPICS = [
  'followupdates',
  'get-recent-changes',
  'my-folders-files',
  'team-member-files',
  'data-templates-and-custom-fields'
];

const FALLBACK_SNIPPETS = [
  'variant',
  'mutliple',
  'update-files-folders',
  'breadcrumbs-of-file',
  'file-property',
  'dt-assoc-with-file-folder',
  'zip-progress-file',
  'un-zip-file',
  'get-recent-changes',
  'data-templates-and-custom-fields',
  'my-folders-files',
  'team-member-files',
  'list-of-all',
  'create-a-new',
  'save-resource-as',
  'invite-new',
  'upload-new-version',
  'restore-to-version',
  'download-file-version',
  'search-records'
];

export function isHttpMethod(value) {
  return ['get', 'post', 'patch', 'put', 'delete', 'head', 'options'].includes(value);
}

export function detectVariantCount(operation) {
  const body = operation.requestBody;
  if (!body || typeof body !== 'object') {
    return 0;
  }

  const content = body.content;
  if (!content || typeof content !== 'object') {
    return 0;
  }

  let max = 0;
  for (const media of Object.values(content)) {
    if (!media || typeof media !== 'object') {
      continue;
    }

    const schema = media.schema;
    if (schema && typeof schema === 'object' && Array.isArray(schema.oneOf)) {
      max = Math.max(max, schema.oneOf.length);
    }
  }

  return max;
}

export function loadSpecOperations(specDir) {
  const files = fs.readdirSync(specDir).filter((file) => file.endsWith('.json')).sort();
  const operations = [];

  for (const file of files) {
    const document = JSON.parse(fs.readFileSync(path.join(specDir, file), 'utf8'));
    const paths = document.paths ?? {};

    for (const [routePath, pathItem] of Object.entries(paths)) {
      if (!pathItem || typeof pathItem !== 'object') {
        continue;
      }

      for (const [method, operation] of Object.entries(pathItem)) {
        if (!isHttpMethod(method) || !operation || typeof operation !== 'object') {
          continue;
        }

        const operationId = typeof operation.operationId === 'string' ? operation.operationId : undefined;
        if (!operationId) {
          continue;
        }

        operations.push({
          operationId,
          method: method.toUpperCase(),
          path: routePath,
          sourceFile: file,
          tags: Array.isArray(operation.tags) ? operation.tags.filter((tag) => typeof tag === 'string') : [],
          variantCount: detectVariantCount(operation)
        });
      }
    }
  }

  return operations;
}

export function isFallbackLikeCommandName(name) {
  if (/(^|:).*-2$/.test(name)) {
    return true;
  }

  if (name.split(':').length >= 4) {
    return true;
  }

  if (/(^|:)(true|false)$/.test(name)) {
    return true;
  }

  if (name.length >= 48) {
    return true;
  }

  return FALLBACK_SNIPPETS.some((snippet) => name.includes(snippet));
}
