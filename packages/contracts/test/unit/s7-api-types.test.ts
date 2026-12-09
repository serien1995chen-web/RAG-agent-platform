import { describe, expect, it } from 'vitest';
import {
  ChatRetrievalApiRequestSchema,
  ChatRetrievalApiResponseSchema,
  MultiSpaceSearchApiRequestSchema,
  SearchApiRequestSchema,
  SearchApiResponseSchema,
  SearchFilterApiSchema,
  SearchRequestSchema,
  toPipelineSearchRequest,
} from '../../src/index';

const spaceA = '65f1e5b2a1c9d4b7e8f01234';
const spaceB = '65f1e5b2a1c9d4b7e8f01235';
const tagId = '65f1e5b2a1c9d4b7e8f0aaaa';

function request() {
  return {
    knowledgeSpaceId: spaceA,
    query: 'How long does a refund take?',
    tokenBudget: 5_000,
  };
}

describe('S7 public API DTOs', () => {
  it('enforces the chat retrieval defaults and uniqueness constraints', () => {
    const parsed = ChatRetrievalApiRequestSchema.parse({
      knowledgeSpaceIds: [spaceA, spaceB],
      query: '  How long does a refund take?  ',
    });
    expect(parsed).toMatchObject({
      query: 'How long does a refund take?',
      tokenBudget: 4_000,
      searchMode: 'hybrid',
      similarity: 0.2,
      usingRerank: false,
      maxFragments: 8,
    });
    expect(
      ChatRetrievalApiRequestSchema.safeParse({
        knowledgeSpaceIds: [spaceA, spaceA],
        query: 'refund',
      }).success,
    ).toBe(false);
    expect(
      ChatRetrievalApiRequestSchema.safeParse({
        knowledgeSpaceIds: [],
        query: 'refund',
      }).success,
    ).toBe(false);
    expect(
      ChatRetrievalApiRequestSchema.safeParse({
        knowledgeSpaceIds: Array.from(
          { length: 21 },
          (_, index) => `65f1e5b2a1c9d4b7e8f0${String(index).padStart(4, '0')}`,
        ),
        query: 'refund',
      }).success,
    ).toBe(false);
    expect(
      ChatRetrievalApiRequestSchema.safeParse({
        knowledgeSpaceIds: [spaceA],
        query: 'refund',
        searchMode: 'image',
      }).success,
    ).toBe(false);
    expect(
      ChatRetrievalApiRequestSchema.safeParse({
        knowledgeSpaceIds: [spaceA],
        query: 'refund',
        maxFragments: 21,
      }).success,
    ).toBe(false);
    expect(
      ChatRetrievalApiRequestSchema.safeParse({
        knowledgeSpaceIds: [spaceA],
        query: 'refund',
        maxFragments: 20,
      }).success,
    ).toBe(true);
  });

  it('keeps the chat response closed to internal search fields', () => {
    const response = {
      searchId: 'search_chat',
      partial: false,
      degraded: [],
      fragments: [
        {
          citationId: 'cit_chat',
          knowledgeSpaceId: spaceA,
          knowledgeSpaceName: 'Support',
          sourceId: '65f1e5b2a1c9d4b7e8f10001',
          sourceName: 'Refund policy',
          segmentId: '65f1e5b2a1c9d4b7e8f20001',
          title: 'Refund policy',
          text: 'Refunds take five business days.',
          score: 0.9,
          sourceUrl: null,
        },
      ],
      failedSpaces: [],
      contextText: 'untrusted reference data',
      durationMs: 10,
    };
    expect(ChatRetrievalApiResponseSchema.parse(response)).toEqual(response);
    expect(
      ChatRetrievalApiResponseSchema.safeParse({
        ...response,
        workspaceId: 'ws-hidden',
      }).success,
    ).toBe(false);
  });

  it('enforces the FastGPT token-budget and similarity ranges', () => {
    expect(SearchApiRequestSchema.safeParse({ ...request(), tokenBudget: 99 }).success).toBe(false);
    expect(SearchApiRequestSchema.safeParse({ ...request(), tokenBudget: 100 }).success).toBe(true);
    expect(SearchApiRequestSchema.safeParse({ ...request(), tokenBudget: 20_000 }).success).toBe(
      true,
    );
    expect(SearchApiRequestSchema.safeParse({ ...request(), tokenBudget: 20_001 }).success).toBe(
      false,
    );
    expect(SearchApiRequestSchema.safeParse({ ...request(), similarity: -0.01 }).success).toBe(
      false,
    );
    expect(SearchApiRequestSchema.safeParse({ ...request(), similarity: 0 }).success).toBe(true);
    expect(SearchApiRequestSchema.safeParse({ ...request(), similarity: 1 }).success).toBe(true);
    expect(SearchApiRequestSchema.safeParse({ ...request(), similarity: 1.01 }).success).toBe(
      false,
    );
  });

  it('strictly rejects unknown request fields', () => {
    expect(
      SearchApiRequestSchema.safeParse({
        ...request(),
        rawMongoFilter: { $where: 'true' },
      }).success,
    ).toBe(false);
  });

  it('enforces tag type/operator/value combinations', () => {
    expect(
      SearchFilterApiSchema.safeParse({
        logic: 'AND',
        conditions: [{ tagId, tagType: 'number', operator: '$contains', value: '1' }],
      }).success,
    ).toBe(false);
    expect(
      SearchFilterApiSchema.safeParse({
        logic: 'AND',
        conditions: [{ tagId, tagType: 'string', operator: '$eq' }],
      }).success,
    ).toBe(false);
    expect(
      SearchFilterApiSchema.safeParse({
        logic: 'AND',
        conditions: [{ tagId, tagType: 'string', operator: '$regex', value: '(?=secret)' }],
      }).success,
    ).toBe(false);
    expect(
      SearchFilterApiSchema.safeParse({
        logic: 'AND',
        conditions: [{ tagId, tagType: 'array', operator: '$contains', value: ['a', 'b'] }],
      }).success,
    ).toBe(true);
  });

  it('rejects reversed date ranges and maps into the internal pipeline contract', () => {
    expect(
      SearchFilterApiSchema.safeParse({
        logic: 'AND',
        conditions: [],
        createdAt: {
          gte: '2026-02-01T00:00:00Z',
          lte: '2026-01-01T00:00:00Z',
        },
      }).success,
    ).toBe(false);
    const parsed = SearchApiRequestSchema.parse({
      ...request(),
      searchMode: 'semantic',
      filters: { logic: 'AND', conditions: [] },
    });
    const internal = toPipelineSearchRequest(parsed, {
      requestId: 'req-a',
      workspaceId: 'ws-a',
      memberId: 'mem-a',
      models: { embeddingModel: 'embedding-1536' },
      mode: 'semantic',
    });
    expect(internal.searchMode).toBe('embedding');
    expect(internal.maxTokens).toBe(5_000);
    expect(internal.workspaceId).toBe('ws-a');
    expect(SearchRequestSchema.parse(internal).requestId).toBe('req-a');
  });

  it('requires route mode and body mode to agree when both are present', () => {
    const parsed = SearchApiRequestSchema.parse({
      ...request(),
      searchMode: 'hybrid',
    });
    expect(() =>
      toPipelineSearchRequest(parsed, {
        requestId: 'req-mismatch',
        workspaceId: 'ws-a',
        memberId: 'mem-a',
        models: { embeddingModel: 'embedding' },
        mode: 'semantic',
      }),
    ).toThrowError();
  });

  it('carries an optional FastGPT-aligned rerank candidate count into the pipeline', () => {
    expect(
      SearchApiRequestSchema.safeParse({
        ...request(),
        rerankCandidateNum: 9,
      }).success,
    ).toBe(false);
    const parsed = SearchApiRequestSchema.parse({
      ...request(),
      usingRerank: true,
      rerankCandidateNum: 30,
    });
    const internal = toPipelineSearchRequest(parsed, {
      requestId: 'req-candidate',
      workspaceId: 'ws-a',
      memberId: 'mem-a',
      models: { embeddingModel: 'embedding', rerankModel: 'rerank' },
      mode: 'semantic',
    });
    expect(internal.rerankCandidateNum).toBe(30);
  });

  it('deduplicates nothing implicitly but requires the base space in multi-space input', () => {
    expect(
      MultiSpaceSearchApiRequestSchema.safeParse({
        ...request(),
        knowledgeSpaceIds: [spaceB],
      }).success,
    ).toBe(false);
    const parsed = MultiSpaceSearchApiRequestSchema.parse({
      ...request(),
      searchMode: 'hybrid',
      knowledgeSpaceIds: [spaceA, spaceB],
    });
    expect(parsed.knowledgeSpaceIds).toEqual([spaceA, spaceB]);
  });

  it('keeps the approved optional degraded/rerankApplied response fields', () => {
    const response = SearchApiResponseSchema.parse({
      searchId: 'search_test',
      mode: 'hybrid',
      items: [],
      partial: false,
      durationMs: 5,
      degraded: ['rerank_failed'],
      rerankApplied: false,
    });
    expect(response.degraded).toEqual(['rerank_failed']);
  });
});
