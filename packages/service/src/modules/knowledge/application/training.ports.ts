import type { TenantContext } from '../../../shared/persistence/knowledge/tenant';
import type { KnowledgeSourceDoc } from '../../../shared/persistence/schemas/knowledge-catalog.schemas';

export type TrainingStageMode =
  | 'parse'
  | 'imageParse'
  | 'qa'
  | 'image'
  | 'auto'
  | 'index'
  | 'rebuild'
  | 'ready';

export interface TrainingStageView {
  mode: TrainingStageMode;
  status: 'not_started' | 'waiting' | 'running' | 'ready' | 'error';
  queuedCount: number;
  trainingCount: number;
  errorCount: number;
}

export interface TrainingDetailView {
  sourceId: string;
  trainingType: 'chunk' | 'qa' | 'imageParse';
  stages: TrainingStageView[];
  totalErrors: number;
  trainedCount: number;
}

export interface TrainingErrorItemView {
  id: string;
  sourceId: string;
  dataId: string | null;
  chunkIndex: number | null;
  stage: Exclude<TrainingStageMode, 'ready'>;
  status: 'error' | 'rebuild_failed';
  error: {
    code: string;
    retryable: boolean;
  };
  editable: boolean;
  deletable: boolean;
  version: number | null;
}

export interface TrainingSourceSummary {
  id: string;
  name: string;
  kind: KnowledgeSourceDoc['kind'];
  processingStatus: KnowledgeSourceDoc['processingStatus'];
}

export interface TrainingErrorGroupView {
  source: TrainingSourceSummary;
  errorCount: number;
  items: TrainingErrorItemView[];
  hasMoreItems: boolean;
  nextItemCursor: string | null;
}

export interface TrainingErrorPage<T> {
  items: T[];
  pageInfo: {
    nextCursor: string | null;
    hasMore: boolean;
  };
}

export interface TrainingProjectionPort {
  detail(sourceId: string, context: TenantContext): Promise<TrainingDetailView>;
  sourceErrors(
    sourceId: string,
    query: { cursor?: string; limit?: string | number },
    context: TenantContext,
  ): Promise<TrainingErrorPage<TrainingErrorItemView>>;
  sourceErrorGroups(
    sourceIds: readonly string[],
    context: TenantContext,
    itemLimit?: number,
  ): Promise<TrainingErrorGroupView[]>;
  errorSourceCandidates(
    spaceId: string,
    offset: number,
    limit: number,
    context: TenantContext,
  ): Promise<{
    items: Array<{ id: string }>;
    nextOffset: number;
  }>;
  allErrorIds(sourceId: string, context: TenantContext): Promise<TrainingErrorItemView[]>;
  getSegmentError(
    segmentId: string,
    sourceId: string,
    context: TenantContext,
  ): Promise<{ id: string; version: number } | null>;
  getSourceErrorJob(
    jobId: string,
    sourceId: string,
    context: TenantContext,
  ): Promise<{ version: number } | null>;
}
