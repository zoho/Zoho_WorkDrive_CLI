import { z } from 'zod';
import rawOverlay from './cli-overrides.json' with { type: 'json' };

export interface CliOverlayParamOverride {
  flag?: string | undefined;
  description?: string | undefined;
  required?: boolean | undefined;
  value?: string | number | boolean | undefined;
}

export interface CliOverlayVariantMatch {
  attributeEquals?: Record<string, string | number | boolean> | undefined;
  attributeNames?: string[] | undefined;
  titleEquals?: string | undefined;
  titleIncludes?: string | undefined;
  dataIsArray?: boolean | undefined;
}

export interface CliOverlayFixedBodyParam {
  name: string;
  value: string | number | boolean;
}

export interface CliOverlayVariantOverride {
  command: string;
  fixedBodyParams?: CliOverlayFixedBodyParam[] | undefined;
  description?: string | undefined;
  params?: Record<string, CliOverlayParamOverride> | undefined;
  match?: CliOverlayVariantMatch | undefined;
  examples?: string[] | undefined;
}

export interface CliOverlayOperationOverride {
  group?: string | undefined;
  command?: string | undefined;
  description?: string | undefined;
  params?: Record<string, CliOverlayParamOverride> | undefined;
  variants?: CliOverlayVariantOverride[] | undefined;
  examples?: string[] | undefined;
}

export interface CliOverlaySourceSection {
  namespace: string;
  title?: string | undefined;
  description?: string | undefined;
  operations: Record<string, CliOverlayOperationOverride>;
}

export interface CliOverlaySource {
  schemaVersion: number;
  tagAliases: Record<string, string>;
  sections: CliOverlaySourceSection[];
}

export interface CliOverlayManifest {
  tags: Record<string, string>;
  operations: Record<string, CliOverlayOperationOverride>;
}

const paramOverrideSchema = z.object({
  flag: z.string().optional(),
  description: z.string().optional(),
  required: z.boolean().optional(),
  value: z.union([z.string(), z.number(), z.boolean()]).optional()
}).strict();

const variantMatchSchema = z.object({
  attributeEquals: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  attributeNames: z.array(z.string()).optional(),
  titleEquals: z.string().optional(),
  titleIncludes: z.string().optional(),
  dataIsArray: z.boolean().optional()
}).strict().refine((value) => Object.keys(value).length > 0, {
  message: 'variant match must declare at least one matcher'
});

const fixedBodyParamSchema = z.object({
  name: z.string().min(1),
  value: z.union([z.string(), z.number(), z.boolean()])
}).strict();

const variantOverrideSchema = z.object({
  command: z.string().min(1),
  fixedBodyParams: z.array(fixedBodyParamSchema).optional(),
  description: z.string().optional(),
  params: z.record(z.string(), paramOverrideSchema).optional(),
  match: variantMatchSchema.optional(),
  examples: z.array(z.string()).optional()
}).strict() satisfies z.ZodType<CliOverlayVariantOverride>;

const operationOverrideSchema = z.object({
  group: z.string().optional(),
  command: z.string().optional(),
  description: z.string().optional(),
  params: z.record(z.string(), paramOverrideSchema).optional(),
  variants: z.array(variantOverrideSchema).optional(),
  examples: z.array(z.string()).optional()
}).strict() satisfies z.ZodType<CliOverlayOperationOverride>;

const overlaySourceSectionSchema = z.object({
  namespace: z.string().min(1),
  title: z.string().optional(),
  description: z.string().optional(),
  operations: z.record(z.string(), operationOverrideSchema)
}).strict() satisfies z.ZodType<CliOverlaySourceSection>;

const overlaySourceSchema = z.object({
  schemaVersion: z.number().int().positive(),
  tagAliases: z.record(z.string(), z.string()),
  sections: z.array(overlaySourceSectionSchema)
}).strict() satisfies z.ZodType<CliOverlaySource>;

const parsedOverlaySource = overlaySourceSchema.parse(rawOverlay);
const parsedOverlay = flattenCliOverlaySource(parsedOverlaySource);

export function loadCliOverlay(): CliOverlayManifest {
  return parsedOverlay;
}

export function loadCliOverlaySource(): CliOverlaySource {
  return parsedOverlaySource;
}

function flattenCliOverlaySource(source: CliOverlaySource): CliOverlayManifest {
  const namespaceSet = new Set<string>();
  const operations: Record<string, CliOverlayOperationOverride> = {};

  for (const section of source.sections) {
    if (namespaceSet.has(section.namespace)) {
      throw new Error(`CLI overlay declares duplicate namespace section '${section.namespace}'.`);
    }
    namespaceSet.add(section.namespace);

    for (const [operationId, override] of Object.entries(section.operations)) {
      if (operations[operationId] !== undefined) {
        throw new Error(`CLI overlay declares duplicate operation override '${operationId}'.`);
      }

      operations[operationId] = {
        ...override,
        group: override.group ?? section.namespace
      };
    }
  }

  return {
    tags: source.tagAliases,
    operations
  };
}
