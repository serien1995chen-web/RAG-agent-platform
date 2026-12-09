import { z } from 'zod';
import { createKnowledgeError } from '../errors/knowledge-errors';
import type { ModelSelection, SearchRequest } from './types';

const SearchObjectIdSchema = z.string().regex(/^[a-f0-9]{24}$/);
const SEARCH_MODES = ['semantic', 'fulltext', 'hybrid'] as const;
const FILTER_LOGIC = ['AND', 'OR'] as const;

const STRING_OPERATORS = [
  '$eq',
  '$ne',
  '$contains',
  '$notContains',
  '$startsWith',
  '$endsWith',
  '$regex',
  '$empty',
  '$notEmpty',
] as const;
const NUMBER_OPERATORS = [
  '$eq',
  '$ne',
  '$gt',
  '$lt',
  '$gte',
  '$lte',
  '$empty',
  '$notEmpty',
] as const;
const DATETIME_OPERATORS = NUMBER_OPERATORS;
const ARRAY_OPERATORS = [
  '$is',
  '$isNot',
  '$contains',
  '$notContains',
  '$in',
  '$notIn',
  '$empty',
  '$notEmpty',
] as const;

function requiresValue(operator: string): boolean {
  return operator !== '$empty' && operator !== '$notEmpty';
}

function hasOverlappingQuantifiedAlternation(pattern: string): boolean {
  const groups = /\((?:[^()\\]|\\.)*\)(?:[*+]|\{\d*,?\d*\})/g;
  for (const group of pattern.matchAll(groups)) {
    const value = group[0];
    const open = value.indexOf('(');
    const close = value.lastIndexOf(')');
    const alternatives = value
      .slice(open + 1, close)
      .replace(/^\?:/, '')
      .split('|')
      .map((item) => item.replace(/^\(\?:/, '').replace(/^\^|\$$/g, ''))
      .filter(Boolean);
    for (let left = 0; left < alternatives.length; left += 1) {
      for (let right = left + 1; right < alternatives.length; right += 1) {
        const first = alternatives[left]!;
        const second = alternatives[right]!;
        if (
          first.startsWith(second) ||
          second.startsWith(first) ||
          [...first][0] === [...second][0]
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

export function isRe2CompatibleRegexSubset(pattern: string): boolean {
  const length = [...pattern].length;
  if (length < 1 || length > 64) return false;
  if (/\\[1-9]|\\k<|\\g<|\(\?P=|\(\?R|\(\?0|\(\?[=!<]|\(\?>/.test(pattern)) return false;
  if (/(?:\*|\+|\?|\{[^}]+\})\+/.test(pattern)) return false;
  if (hasOverlappingQuantifiedAlternation(pattern)) return false;
  try {
    new RegExp(pattern, 'u');
    return true;
  } catch {
    return false;
  }
}

export const TagStringFilterConditionSchema = z
  .object({
    tagId: SearchObjectIdSchema,
    tagType: z.literal('string'),
    operator: z.enum(STRING_OPERATORS),
    value: z.string().max(256).optional(),
  })
  .strict()
  .superRefine((condition, context) => {
    if (requiresValue(condition.operator) && condition.value === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['value'],
        message: 'value is required for this operator',
      });
    }
    if (condition.operator === '$regex' && condition.value !== undefined) {
      if (!isRe2CompatibleRegexSubset(condition.value)) {
        context.addIssue({
          code: 'custom',
          path: ['value'],
          message: 'regex must use a safe RE2-compatible subset',
        });
      }
    }
  });

export const TagNumberFilterConditionSchema = z
  .object({
    tagId: SearchObjectIdSchema,
    tagType: z.literal('number'),
    operator: z.enum(NUMBER_OPERATORS),
    value: z.number().finite().optional(),
  })
  .strict()
  .superRefine((condition, context) => {
    if (requiresValue(condition.operator) && condition.value === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['value'],
        message: 'value is required for this operator',
      });
    }
  });

export const TagDatetimeFilterConditionSchema = z
  .object({
    tagId: SearchObjectIdSchema,
    tagType: z.literal('datetime'),
    operator: z.enum(DATETIME_OPERATORS),
    value: z.number().int().safe().optional(),
  })
  .strict()
  .superRefine((condition, context) => {
    if (requiresValue(condition.operator) && condition.value === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['value'],
        message: 'value is required for this operator',
      });
    }
  });

export const TagArrayFilterConditionSchema = z
  .object({
    tagId: SearchObjectIdSchema,
    tagType: z.literal('array'),
    operator: z.enum(ARRAY_OPERATORS),
    value: z.union([z.string(), z.array(z.string()).min(1).max(100)]).optional(),
  })
  .strict()
  .superRefine((condition, context) => {
    if (requiresValue(condition.operator) && condition.value === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['value'],
        message: 'value is required for this operator',
      });
    }
  });

export const TagFilterConditionSchema = z.union([
  TagStringFilterConditionSchema,
  TagNumberFilterConditionSchema,
  TagDatetimeFilterConditionSchema,
  TagArrayFilterConditionSchema,
]);

const SearchCreatedAtSchema = z
  .object({
    gte: z.string().datetime({ offset: true }).optional(),
    lte: z.string().datetime({ offset: true }).optional(),
  })
  .strict()
  .superRefine((range, context) => {
    if (range.gte && range.lte && Date.parse(range.gte) > Date.parse(range.lte)) {
      context.addIssue({
        code: 'custom',
        path: ['gte'],
        message: 'gte must not be later than lte',
      });
    }
  });

export const SearchFilterApiSchema = z
  .object({
    logic: z.enum(FILTER_LOGIC).default('AND'),
    conditions: z.array(TagFilterConditionSchema).max(64).default([]),
    createdAt: SearchCreatedAtSchema.optional(),
    sourceIds: z.array(SearchObjectIdSchema).max(200).optional(),
    directoryIds: z.array(SearchObjectIdSchema).max(200).optional(),
  })
  .strict();

const SearchRequestObject = z.object({
  knowledgeSpaceId: SearchObjectIdSchema,
  query: z.string().max(20_000),
  tokenBudget: z.number().int().min(100).max(20_000),
  similarity: z.number().min(0).max(1).default(0.2),
  searchMode: z.enum(SEARCH_MODES).optional(),
  embeddingWeight: z.number().min(0).max(1).default(0.5),
  usingRerank: z.boolean().default(false),
  rerankWeight: z.number().min(0).max(1).default(0.5),
  rerankModelId: z.string().min(1).max(256).optional(),
  rerankCandidateNum: z.number().int().min(10).max(100).optional(),
  queryOptimizationEnabled: z.boolean().default(false),
  queryOptimizationModelId: z.string().min(1).max(256).optional(),
  queryOptimizationPrompt: z.string().max(20_000).optional(),
  filters: SearchFilterApiSchema.optional(),
});

function requireQuery(
  request: { query: string },
  context: z.RefinementCtx,
  path: Array<string | number> = ['query'],
) {
  if (request.query.trim().length === 0) {
    context.addIssue({
      code: 'custom',
      path,
      message: 'query must not be blank',
    });
  }
}

export const SearchApiRequestSchema = SearchRequestObject.strict().superRefine(requireQuery);
export const MultiSpaceSearchApiRequestSchema = SearchRequestObject.extend({
  knowledgeSpaceIds: z.array(SearchObjectIdSchema).min(1).max(20),
})
  .strict()
  .superRefine((request, context) => {
    requireQuery(request, context);
    if (!request.knowledgeSpaceIds.includes(request.knowledgeSpaceId)) {
      context.addIssue({
        code: 'custom',
        path: ['knowledgeSpaceIds'],
        message: 'knowledgeSpaceIds must include knowledgeSpaceId',
      });
    }
  });

export const ChatRetrievalApiRequestSchema = z
  .object({
    knowledgeSpaceIds: z.array(SearchObjectIdSchema).min(1).max(20),
    query: z.string().trim().min(1).max(20_000),
    tokenBudget: z.number().int().min(100).max(20_000).default(4_000),
    searchMode: z.enum(SEARCH_MODES).default('hybrid'),
    similarity: z.number().min(0).max(1).default(0.2),
    usingRerank: z.boolean().default(false),
    maxFragments: z.number().int().min(1).max(20).default(8),
  })
  .strict()
  .superRefine((request, context) => {
    if (new Set(request.knowledgeSpaceIds).size !== request.knowledgeSpaceIds.length) {
      context.addIssue({
        code: 'custom',
        path: ['knowledgeSpaceIds'],
        message: 'knowledgeSpaceIds must be unique',
      });
    }
  });

export const ImageSearchApiRequestSchema = SearchRequestObject.extend({
  imageUploadIds: z.array(z.string().min(1).max(64)).max(10).default([]),
})
  .strict()
  .superRefine((request, context) => {
    if (request.query.trim().length === 0 && request.imageUploadIds.length === 0) {
      context.addIssue({
        code: 'custom',
        path: ['query'],
        message: 'query must not be blank unless at least one image is provided',
      });
    }
  });

const DeepStopReasonSchema = z.enum([
  'sufficient',
  'round_limit',
  'token_budget',
  'cost_budget',
  'no_new_evidence',
  'dependency_failure',
]);

export const DeepSearchApiRequestSchema = SearchRequestObject.extend({
  knowledgeSpaceIds: z.array(SearchObjectIdSchema).min(1).max(20),
  tokenBudget: z.number().int().min(500).max(20_000),
  maxRounds: z.number().int().min(1).max(3).default(3),
  roundTokenBudget: z.number().int().min(500).max(20_000).default(5_000),
  stopWhenNoNewEvidence: z.boolean().default(true),
  costBudgetPoints: z
    .number()
    .finite()
    .positive()
    .max(1_000_000)
    .refine((value) => {
      const micros = Math.round(value * 1_000_000);
      return micros >= 1 && Number.isSafeInteger(micros);
    }, 'costBudgetPoints must convert to a positive safe integer number of micros')
    .optional(),
})
  .strict()
  .superRefine((request, context) => {
    requireQuery(request, context);
    if (!request.knowledgeSpaceIds.includes(request.knowledgeSpaceId)) {
      context.addIssue({
        code: 'custom',
        path: ['knowledgeSpaceIds'],
        message: 'knowledgeSpaceIds must include knowledgeSpaceId',
      });
    }
  });

export const SegmentIndexApiSchema = z
  .object({
    indexId: z.string().min(1),
    type: z.enum(['default', 'custom', 'question', 'summary', 'image', 'image_caption']),
    modelId: z.string().min(1),
    dimension: z.union([z.literal(768), z.literal(1024), z.literal(1536), z.literal(3072)]),
    storageType: z.enum(['vector', 'halfvec']),
    vectorProfile: z.enum([
      'knowledge_segment_vectors_768',
      'knowledge_segment_vectors_1024',
      'knowledge_segment_vectors_1536',
      'knowledge_segment_vectors_3072',
    ]),
    vectorId: z.string().uuid(),
    text: z.string(),
    version: z.number().int().nonnegative(),
  })
  .strict()
  .superRefine((index, context) => {
    const expectedStorage = index.dimension === 3072 ? 'halfvec' : 'vector';
    if (index.storageType !== expectedStorage) {
      context.addIssue({
        code: 'custom',
        path: ['storageType'],
        message: `storageType must be ${expectedStorage} for dimension ${index.dimension}`,
      });
    }
    if (!index.vectorProfile.endsWith(String(index.dimension))) {
      context.addIssue({
        code: 'custom',
        path: ['vectorProfile'],
        message: 'vectorProfile must match dimension',
      });
    }
  });

export const SearchSegmentApiSchema = z
  .object({
    id: SearchObjectIdSchema,
    workspaceId: z.string().min(1).max(64),
    knowledgeSpaceId: SearchObjectIdSchema,
    sourceId: SearchObjectIdSchema,
    searchEnabled: z.boolean(),
    order: z.number().int().nonnegative(),
    question: z.string(),
    answer: z.string(),
    content: z.string(),
    metadata: z.record(z.string(), z.unknown()).default({}),
    indexes: z.array(SegmentIndexApiSchema).default([]),
    indexStatus: z.enum([
      'pending',
      'indexing',
      'indexed',
      'error',
      'rebuilding',
      'rebuild_failed',
    ]),
    indexErrorCode: z.string().nullable().optional(),
    imageBlobRefId: SearchObjectIdSchema.nullable().optional(),
    version: z.number().int().nonnegative(),
  })
  .strict();

const CitationSourceUrlSchema = z
  .string()
  .url()
  .refine((value) => /^https?:\/\//i.test(value), 'sourceUrl must use http or https');

export const CitationApiSchema = z
  .object({
    citationId: z.string().min(1),
    segmentId: SearchObjectIdSchema,
    sourceId: SearchObjectIdSchema,
    knowledgeSpaceId: SearchObjectIdSchema,
    title: z.string().min(1),
    sourceUrl: CitationSourceUrlSchema.nullable(),
    segmentRange: z
      .object({
        start: z.number().int().nonnegative(),
        end: z.number().int().nonnegative(),
      })
      .strict()
      .refine((range) => range.end >= range.start, 'segmentRange.end must be >= start'),
    score: z.number().finite(),
    version: z.number().int().nonnegative(),
    quoteText: z.string(),
    snapshotHash: z.string().regex(/^[a-f0-9]{64}$/),
    expiresAt: z.string().datetime({ offset: true }),
  })
  .strict();

export const SearchImagePreviewApiSchema = z
  .object({
    url: z
      .string()
      .url()
      .refine((value) => /^https?:\/\//i.test(value), 'image preview URL must use http or https'),
    expiresAt: z.string().datetime({ offset: true }),
  })
  .strict();

export const SearchApiItemSchema = z
  .object({
    segment: SearchSegmentApiSchema,
    score: z.number().finite(),
    citation: CitationApiSchema,
    imagePreview: SearchImagePreviewApiSchema.optional(),
  })
  .strict();

export const SearchApiResponseSchema = z
  .object({
    searchId: z.string().startsWith('search_'),
    mode: z.enum(['semantic', 'fulltext', 'hybrid', 'image', 'multi_space']),
    items: z.array(SearchApiItemSchema).max(50),
    partial: z.boolean(),
    durationMs: z.number().int().nonnegative(),
    degraded: z.array(z.string().min(1).max(64)).max(64).optional(),
    rerankApplied: z.boolean().optional(),
  })
  .strict();

export const ChatRetrievalFragmentSchema = z
  .object({
    citationId: z.string().min(1),
    knowledgeSpaceId: SearchObjectIdSchema,
    knowledgeSpaceName: z.string().min(1).max(120),
    sourceId: SearchObjectIdSchema,
    sourceName: z.string().min(1),
    segmentId: SearchObjectIdSchema,
    title: z.string().min(1),
    text: z.string().min(1),
    score: z.number().finite(),
    sourceUrl: CitationSourceUrlSchema.nullable(),
  })
  .strict();

export const ChatRetrievalFailureSchema = z
  .object({
    knowledgeSpaceId: SearchObjectIdSchema,
    code: z.string().min(1).max(64),
    reason: z.string().min(1).max(128),
  })
  .strict();

export const ChatRetrievalApiResponseSchema = z
  .object({
    searchId: z.string().startsWith('search_'),
    partial: z.boolean(),
    degraded: z.array(z.string().min(1).max(64)).max(64),
    fragments: z.array(ChatRetrievalFragmentSchema).max(20),
    failedSpaces: z.array(ChatRetrievalFailureSchema).max(20),
    contextText: z.string().min(1),
    durationMs: z.number().int().nonnegative(),
  })
  .strict();

export const DeepSearchRoundSchema = z
  .object({
    round: z.number().int().min(1).max(3),
    queries: z.array(z.string().min(1)).min(1).max(5),
    candidateCount: z.number().int().min(0),
    sufficient: z.boolean(),
    inputTokens: z.number().int().min(0),
    outputTokens: z.number().int().min(0),
    aiPoints: z.number().finite().nonnegative(),
    permissionRevision: z.number().int().nonnegative(),
  })
  .strict();

export const DeepSearchApiResponseSchema = SearchApiResponseSchema.extend({
  mode: z.literal('multi_space'),
  rounds: z.array(DeepSearchRoundSchema).min(1).max(3),
  stopReason: DeepStopReasonSchema,
  usage: z
    .object({
      inputTokens: z.number().int().min(0),
      outputTokens: z.number().int().min(0),
      aiPoints: z.number().finite().nonnegative(),
      aiPointsMicros: z.number().int().safe().nonnegative(),
      costBudgetPoints: z.number().finite().nonnegative(),
      remainingAiPoints: z.number().finite().nonnegative(),
    })
    .strict(),
}).strict();

export const DeepPlannerOutputSchema = z
  .object({
    queries: z
      .array(z.string().refine((value) => value.trim().length > 0, 'query must not be blank'))
      .min(1)
      .max(5),
    sufficient: z.boolean(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.queries.reduce((total, query) => total + [...query].length, 0) > 20_000) {
      context.addIssue({
        code: 'custom',
        path: ['queries'],
        message: 'total query length must be <= 20000 code points',
      });
    }
  });

export type SearchApiMode = (typeof SEARCH_MODES)[number];
export type SearchFilterApi = z.infer<typeof SearchFilterApiSchema>;
export type TagFilterCondition = z.infer<typeof TagFilterConditionSchema>;
export type SearchApiRequest = z.infer<typeof SearchApiRequestSchema>;
export type MultiSpaceSearchApiRequest = z.infer<typeof MultiSpaceSearchApiRequestSchema>;
export type ChatRetrievalApiRequest = z.infer<typeof ChatRetrievalApiRequestSchema>;
export type ImageSearchApiRequest = z.infer<typeof ImageSearchApiRequestSchema>;
export type DeepSearchApiRequest = z.infer<typeof DeepSearchApiRequestSchema>;
export type DeepSearchRound = z.infer<typeof DeepSearchRoundSchema>;
export type DeepPlannerOutput = z.infer<typeof DeepPlannerOutputSchema>;
export type SearchApiResponse = z.infer<typeof SearchApiResponseSchema>;
export type DeepSearchApiResponse = z.infer<typeof DeepSearchApiResponseSchema>;
export type SearchApiItem = z.infer<typeof SearchApiItemSchema>;
export type ChatRetrievalFragment = z.infer<typeof ChatRetrievalFragmentSchema>;
export type ChatRetrievalFailure = z.infer<typeof ChatRetrievalFailureSchema>;
export type ChatRetrievalApiResponse = z.infer<typeof ChatRetrievalApiResponseSchema>;
export type SearchImagePreviewApi = z.infer<typeof SearchImagePreviewApiSchema>;
export type CitationApi = z.infer<typeof CitationApiSchema>;
export type SearchSegmentApi = z.infer<typeof SearchSegmentApiSchema>;

const INTERNAL_MODE = {
  semantic: 'embedding',
  fulltext: 'fullTextRecall',
  hybrid: 'mixedRecall',
} as const;

export interface PipelineSearchContext {
  requestId: string;
  workspaceId: string;
  memberId: string;
  models: ModelSelection;
  mode?: SearchApiMode;
  limit?: number;
  knowledgeSpaceIds?: readonly string[];
  indexVersion?: string;
}

export function toPipelineSearchRequest(
  request: SearchApiRequest | MultiSpaceSearchApiRequest,
  context: PipelineSearchContext,
): SearchRequest {
  const mode = context.mode ?? request.searchMode ?? 'hybrid';
  if (request.searchMode !== undefined && request.searchMode !== mode) {
    throw createKnowledgeError({
      code: 'KNOWLEDGE_VALIDATION_FAILED',
      requestId: context.requestId,
      traceId: context.requestId,
      details: {
        field: 'searchMode',
        expected: mode,
        actual: request.searchMode,
      },
    });
  }
  const knowledgeSpaceIds =
    context.knowledgeSpaceIds && context.knowledgeSpaceIds.length > 0
      ? [...context.knowledgeSpaceIds]
      : [request.knowledgeSpaceId];
  return {
    requestId: context.requestId,
    workspaceId: context.workspaceId,
    memberId: context.memberId,
    knowledgeSpaceIds,
    ...(request.filters?.sourceIds ? { sourceIds: request.filters.sourceIds } : {}),
    textQueries: [request.query],
    imageQueries: [],
    models: context.models,
    ...(context.indexVersion ? { indexVersion: context.indexVersion } : {}),
    searchMode: INTERNAL_MODE[mode],
    limit: context.limit ?? 10,
    maxTokens: request.tokenBudget,
    similarity: request.similarity,
    rerankCandidateNum: request.rerankCandidateNum,
    weights: {
      embedding: request.embeddingWeight,
      rerank: request.rerankWeight,
    },
  };
}

export function withPipelineImageQueries(
  request: SearchRequest,
  imageQueries: NonNullable<SearchRequest['imageQueries']>,
): SearchRequest {
  if (imageQueries.length < 1 || imageQueries.length > 10) {
    throw createKnowledgeError({
      code: 'KNOWLEDGE_VALIDATION_FAILED',
      requestId: request.requestId,
      traceId: request.requestId,
      details: { field: 'imageQueries', min: 1, max: 10 },
    });
  }
  return { ...request, imageQueries };
}

export function citationRangeSchema() {
  return z
    .object({
      start: z.number().int().nonnegative(),
      end: z.number().int().nonnegative(),
    })
    .strict()
    .refine((range) => range.end >= range.start, 'segmentRange.end must be >= start');
}
