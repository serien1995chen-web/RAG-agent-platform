import { readFileSync } from 'node:fs';
import { z } from 'zod';
import {
  S5_VECTOR_DIMENSIONS,
  type ModelLimits,
} from '../../modules/knowledge/application/s5-model-ports';
import { ConfigValidationException } from './config-error';
import { resolveSecretRef } from './secret-ref';

type EnvSource = Readonly<Record<string, string | undefined>>;

const ManifestModelSchema = z
  .object({
    id: z.string().trim().min(1).max(256),
    displayName: z.string().trim().min(1).max(256),
    provider: z.string().trim().min(1).max(128),
    type: z.enum(['llm', 'embedding']),
    capabilities: z.array(z.string().trim().min(1).max(128)).min(1),
    tags: z.array(z.string().trim().min(1).max(64)).optional(),
    dimension: z.number().int().nullable().optional(),
    limits: z
      .object({
        maxToken: z.number().int().positive().optional(),
        defaultToken: z.number().int().positive().optional(),
        maxContext: z.number().int().positive().optional(),
        maxResponse: z.number().int().positive().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const LiteLlmKnowledgeCatalogSchema = z
  .object({
    schemaVersion: z.literal(1),
    models: z.array(ManifestModelSchema).min(1),
    defaults: z
      .object({
        embedding: z.string().trim().min(1),
        textLLM: z.string().trim().min(1),
        imageLLM: z.string().trim().min(1),
      })
      .strict(),
  })
  .strict()
  .superRefine((catalog, context) => {
    const ids = new Set<string>();
    for (const [index, model] of catalog.models.entries()) {
      if (ids.has(model.id)) {
        context.addIssue({
          code: 'custom',
          path: ['models', index, 'id'],
          message: 'model ids must be unique',
        });
      }
      ids.add(model.id);
      if (model.type === 'embedding') {
        if (
          model.dimension === null ||
          model.dimension === undefined ||
          !(S5_VECTOR_DIMENSIONS as readonly number[]).includes(model.dimension)
        ) {
          context.addIssue({
            code: 'custom',
            path: ['models', index, 'dimension'],
            message: 'embedding requires a supported fixed dimension',
          });
        }
        if (!model.capabilities.includes('text-embedding')) {
          context.addIssue({
            code: 'custom',
            path: ['models', index, 'capabilities'],
            message: 'embedding requires text-embedding',
          });
        }
      } else {
        if (model.dimension !== null && model.dimension !== undefined) {
          context.addIssue({
            code: 'custom',
            path: ['models', index, 'dimension'],
            message: 'chat models cannot declare an embedding dimension',
          });
        }
        if (!model.capabilities.includes('chat')) {
          context.addIssue({
            code: 'custom',
            path: ['models', index, 'capabilities'],
            message: 'llm requires chat',
          });
        }
      }
    }
    const byId = new Map(catalog.models.map((model) => [model.id, model]));
    const defaults = [
      ['embedding', 'embedding', 'text-embedding'],
      ['textLLM', 'llm', 'chat'],
      ['imageLLM', 'llm', 'vision'],
    ] as const;
    for (const [key, type, capability] of defaults) {
      const model = byId.get(catalog.defaults[key]);
      if (!model || model.type !== type || !model.capabilities.includes(capability)) {
        context.addIssue({
          code: 'custom',
          path: ['defaults', key],
          message: 'default model must satisfy its server-defined role',
        });
      }
    }
  });

export type LiteLlmKnowledgeCatalog = z.infer<typeof LiteLlmKnowledgeCatalogSchema>;

export interface S5LiteLlmConfig {
  mode: 'mock' | 'real';
  baseUrl: string | null;
  apiKeyRef: string | null;
  catalog: LiteLlmKnowledgeCatalog | null;
}

const SecretRefSchema = z.string().regex(/^env:[A-Za-z_][A-Za-z0-9_]*$/);

function read(env: EnvSource, key: string): string | undefined {
  const value = env[key]?.trim();
  return value ? value : undefined;
}

function parseCatalog(raw: string): LiteLlmKnowledgeCatalog {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new ConfigValidationException(['KB_MODEL_CATALOG_FILE: invalid JSON']);
  }
  const parsed = LiteLlmKnowledgeCatalogSchema.safeParse(value);
  if (!parsed.success) {
    throw new ConfigValidationException(
      parsed.error.issues.map(
        (issue) => `KB_MODEL_CATALOG_FILE.${issue.path.join('.') || 'value'}: ${issue.message}`,
      ),
    );
  }
  return parsed.data;
}

export function loadS5LiteLlmConfig(env: EnvSource = process.env): S5LiteLlmConfig {
  const mode = z.enum(['mock', 'real']).parse(read(env, 'KB_EXTERNAL_MODEL_MODE') ?? 'mock');
  if (mode === 'mock') {
    return { mode, baseUrl: null, apiKeyRef: null, catalog: null };
  }
  const baseUrl = read(env, 'LITELLM_BASE_URL');
  if (!baseUrl) throw new ConfigValidationException(['LITELLM_BASE_URL: required in real mode']);
  const parsedUrl = z
    .string()
    .url()
    .refine((value) => ['http:', 'https:'].includes(new URL(value).protocol))
    .safeParse(baseUrl);
  if (!parsedUrl.success) {
    throw new ConfigValidationException(['LITELLM_BASE_URL: must be an http(s) URL']);
  }
  const apiKeyRef = read(env, 'LITELLM_API_KEY_REF') ?? 'env:LITELLM_KNOWLEDGE_API_KEY';
  if (!SecretRefSchema.safeParse(apiKeyRef).success) {
    throw new ConfigValidationException(['LITELLM_API_KEY_REF: must be an env:<NAME> reference']);
  }
  const catalogPath = read(env, 'KB_MODEL_CATALOG_FILE');
  if (!catalogPath) {
    throw new ConfigValidationException(['KB_MODEL_CATALOG_FILE: required in real mode']);
  }
  let raw: string;
  try {
    raw = readFileSync(catalogPath, 'utf8');
  } catch {
    throw new ConfigValidationException(['KB_MODEL_CATALOG_FILE: file could not be read']);
  }
  return {
    mode,
    baseUrl: parsedUrl.data.replace(/\/+$/, ''),
    apiKeyRef,
    catalog: parseCatalog(raw),
  };
}

export function resolveLiteLlmApiKey(config: S5LiteLlmConfig, env: EnvSource): string {
  if (config.mode !== 'real' || !config.apiKeyRef) return 'mock-litellm-token';
  return resolveSecretRef(config.apiKeyRef, env);
}

export type CatalogModelLimits = ModelLimits;
