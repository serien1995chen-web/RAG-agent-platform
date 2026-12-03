import type { CitationApi, SearchApiMode } from '@kb/contracts';
import type {
  AuthorizedCandidate,
  SearchCandidateHydratorPort,
  SearchEngineDeps,
  SourceFilterFacts,
  FilterTagDefinition,
  SearchFilterSummary,
  SearchQueryExpansionResult,
} from '@kb/search';
import type { TenantContext } from '../../../shared/persistence/knowledge/tenant';
import type { S5ModelGatewayPort } from './s5-model-gateway.port';
import type { S09QueryExpansionPort } from './s09-synonym.ports';

export type S7SearchPersistenceMode = SearchApiMode | 'multi_space' | 'image' | 'deep';

export interface S7AuthorizedSpace {
  spaceId: string;
  name?: string;
  workspaceId: string;
  sourcePermissionEnabled: boolean;
}

export interface S7BoundModel {
  modelId: string;
  dimension: 768 | 1024 | 1536 | 3072;
}

export interface S7ResolvedModels {
  embedding: S7BoundModel;
  llm?: S7BoundModel;
  rerank?: S7BoundModel;
}

export interface S7SearchAccessPort {
  assertSearchScope(context: TenantContext): void;
  getAuthorizedSpace(spaceId: string, context: TenantContext): Promise<S7AuthorizedSpace>;
}

export interface S7ModelResolverPort {
  resolveModels(
    spaceId: string,
    usingRerank: boolean,
    context: TenantContext,
    rerankModelId?: string,
  ): Promise<S7ResolvedModels>;
}

export interface S7FilterFactsResult {
  facts: SourceFilterFacts[];
  definitions: FilterTagDefinition[];
}

export interface S7FilterSourcePort {
  listFilterFacts(
    spaceId: string,
    sourceIds: readonly string[] | undefined,
    context: TenantContext,
  ): Promise<S7FilterFactsResult>;
}

export interface S7FullTextHit {
  segmentId: string;
  sourceId: string;
  fullTextVersion?: string | number;
  score: number;
}

export interface S7FullTextSearchPort {
  search(
    input: {
      knowledgeSpaceId: string;
      sourceIds?: string[];
      text: string;
      limit: number;
      options: { timeoutMs: number };
    },
    context: { requestId: string; workspaceId: string },
  ): Promise<S7FullTextHit[]>;
}

export interface S7CandidateAuthorizationPort extends SearchCandidateHydratorPort {
  reauthorizeCitation(
    input: {
      knowledgeSpaceId: string;
      sourceId: string;
      segmentId: string;
    },
    context: TenantContext,
  ): Promise<AuthorizedCandidate | undefined>;
}

export interface S7SearchPipelineFactoryInput {
  space: S7AuthorizedSpace;
  models: S7ResolvedModels;
  usingRerank: boolean;
  context: TenantContext;
  queryExpansion?: SearchEngineDeps['queryExpansion'];
}

export interface S7SearchPipelineFactoryPort {
  create(input: S7SearchPipelineFactoryInput): SearchEngineDeps;
}

export interface S7CitationIssueInput {
  searchId: string;
  searchMode: S7SearchPersistenceMode;
  spaceId: string;
  candidates: readonly AuthorizedCandidate[];
  partial: boolean;
  durationMs: number;
  degradedCodes: string[];
  filterSummary?: SearchFilterSummary;
  queryExpansions?: readonly SearchQueryExpansionResult[];
  queryExpansionSummary?: Record<string, unknown>;
  now: Date;
  deadlineAt?: number;
  signal?: AbortSignal;
}

export interface S7CitationReaderRecord {
  citationId: string;
  searchRequestId: string;
  knowledgeSpaceId: string;
  segmentId: string;
  sourceId: string;
  title: string;
  sourceUrl: string | null;
  segmentRange: { start: number; end: number };
  score: number;
  snapshotHash: string;
  expiresAt: Date;
}

export interface S7CitationPersistencePort {
  issueWithAudit(
    input: S7CitationIssueInput,
    context: TenantContext,
  ): Promise<ReadonlyMap<string, CitationApi>>;
  findCurrent(citationId: string, context: TenantContext): Promise<S7CitationReaderRecord | null>;
}

export interface S7SearchAuditPort {
  appendSearch(
    input: {
      searchId: string;
      searchMode: S7SearchPersistenceMode;
      spaceId: string;
      outcome: 'succeeded' | 'failed';
      partial: boolean;
      resultCount: number;
      degradedCodes: string[];
      durationMs: number;
      filterSummary?: SearchFilterSummary;
      queryExpansions?: readonly SearchQueryExpansionResult[];
      queryExpansionSummary?: Record<string, unknown>;
      failureCode?: string;
      failureChannel?: string;
      errorName?: string;
      errorCode?: string;
      errorIssuePaths?: readonly string[];
    },
    context: TenantContext,
  ): Promise<void>;
}

export interface S7SearchApplicationDependencies {
  access: S7SearchAccessPort;
  models: S7ModelResolverPort;
  filters: S7FilterSourcePort;
  fullText: S7FullTextSearchPort;
  authorization: S7CandidateAuthorizationPort;
  pipeline: S7SearchPipelineFactoryPort;
  citations: S7CitationPersistencePort;
  audits: S7SearchAuditPort;
  synonymExpansion?: S09QueryExpansionPort;
  modelGateway?: S5ModelGatewayPort;
  imagePreviews?: S7ImagePreviewPort;
  now?: () => Date;
  searchIdFactory?: () => string;
  totalTimeoutMs?: {
    single?: number;
    multi?: number;
  };
}

export interface S7CandidateCollection {
  candidates: AuthorizedCandidate[];
  partial: boolean;
  degradedCodes: string[];
  rerankApplied: boolean;
  filterSummary?: SearchFilterSummary;
  queryExpansions: SearchQueryExpansionResult[];
  usage: S7ModelUsage;
}

export interface S7ModelUsage {
  inputTokens: number;
  outputTokens: number;
  embeddingInputTokens?: number;
  rerankInputTokens?: number;
  llmInputTokens?: number;
  llmOutputTokens?: number;
}

export interface S7CitationSignerPort {
  issue(workspaceId: string, uuid?: string): string;
  verify(citationId: string, workspaceId: string): boolean;
}

export interface S7ImagePreviewPort {
  issueImage(input: {
    workspaceId: string;
    blobId: string;
    sourceId: string | null;
    knowledgeSpaceId: string;
    ttlSeconds: number;
    context: TenantContext;
  }): Promise<{ url: string; expiresAt: string }>;
}
