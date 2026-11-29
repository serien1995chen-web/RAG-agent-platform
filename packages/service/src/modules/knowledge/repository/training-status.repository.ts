import { createKnowledgeError } from '@kb/contracts';
import type { Connection, Model, Types } from 'mongoose';
import { registerKnowledgeModels } from '../../../shared/persistence/schemas/knowledge-index';
import type {
  KnowledgeSegmentDoc,
  KnowledgeSourceDoc,
} from '../../../shared/persistence/schemas/knowledge-catalog.schemas';
import type { KnowledgeJobDoc } from '../../../shared/persistence/schemas/knowledge-job.schemas';
import type {
  TrainingDetailView,
  TrainingErrorGroupView,
  TrainingErrorItemView,
  TrainingErrorPage,
  TrainingProjectionPort,
  TrainingStageMode,
  TrainingStageView,
} from '../application/training.ports';
import {
  objectIdOf,
  requireWorkspaceId,
  tenantError,
  type TenantContext,
} from '../../../shared/persistence/knowledge/tenant';

type Plain<T> = T & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

const ACTIVE_JOB_STATUSES = new Set([
  'queued',
  'leased',
  'running',
  'retry_wait',
  'paused',
  'cancelling',
]);
const ERROR_SEGMENT_STATUSES = ['error', 'rebuild_failed'] as const;

function trainingTypeOf(source: Plain<KnowledgeSourceDoc>): TrainingDetailView['trainingType'] {
  const snapshot = source.metadata?.chunkingConfigSnapshot;
  if (typeof snapshot === 'object' && snapshot !== null && !Array.isArray(snapshot)) {
    const value = (snapshot as Record<string, unknown>).trainingType;
    if (value === 'qa' || value === 'imageParse') return value;
  }
  return source.kind === 'image' ? 'imageParse' : 'chunk';
}

function stageOfJob(job: Plain<KnowledgeJobDoc>): Exclude<TrainingStageMode, 'ready'> {
  if (job.kind === 'parse') return 'parse';
  if (job.kind === 'ocr') return 'imageParse';
  if (job.kind === 'qa') return 'qa';
  if (job.kind === 'caption') return 'image';
  if (job.kind === 'rebuild' || job.kind === 'synonym_rebuild') return 'rebuild';
  if (job.kind === 'index' || job.kind === 'embed' || job.kind === 'fulltext') return 'index';
  return 'parse';
}

function configuredModes(
  source: Plain<KnowledgeSourceDoc>,
  jobs: ReadonlyArray<Plain<KnowledgeJobDoc>>,
): TrainingStageMode[] {
  const trainingType = trainingTypeOf(source);
  const snapshot = source.metadata?.chunkingConfigSnapshot;
  const settings =
    typeof snapshot === 'object' && snapshot !== null && !Array.isArray(snapshot)
      ? (snapshot as Record<string, unknown>)
      : {};
  const hasRebuild = jobs.some((job) => job.kind === 'rebuild' || job.kind === 'synonym_rebuild');
  if (hasRebuild) return ['rebuild', 'ready'];

  return [
    'parse',
    ...(trainingType === 'imageParse' ? (['imageParse'] as const) : []),
    ...(trainingType === 'qa' ? (['qa'] as const) : []),
    ...(settings.imageIndex === true ? (['image'] as const) : []),
    ...(settings.autoIndexes === true ? (['auto'] as const) : []),
    'index',
    'ready',
  ];
}

function stageCounts(
  mode: TrainingStageMode,
  jobs: ReadonlyArray<Plain<KnowledgeJobDoc>>,
  segments: ReadonlyArray<Plain<KnowledgeSegmentDoc>>,
) {
  const matching = jobs.filter((job) => stageOfJob(job) === mode);
  return {
    queuedCount: matching.filter((job) => ['queued', 'retry_wait', 'paused'].includes(job.status))
      .length,
    trainingCount: matching.filter((job) =>
      ['leased', 'running', 'cancelling'].includes(job.status),
    ).length,
    errorCount:
      matching.filter((job) => ['failed', 'dead_letter'].includes(job.status)).length +
      (mode === 'index'
        ? segments.filter((segment) =>
            ERROR_SEGMENT_STATUSES.includes(
              segment.indexStatus as (typeof ERROR_SEGMENT_STATUSES)[number],
            ),
          ).length
        : 0),
  };
}

function nextStageStatus(input: {
  mode: TrainingStageMode;
  counts: ReturnType<typeof stageCounts>;
  parseCompleted: boolean;
  allIndexed: boolean;
  sourceReady: boolean;
  sourceFailed: boolean;
}): TrainingStageView['status'] {
  if (input.counts.errorCount > 0) return 'error';
  if (input.counts.trainingCount > 0) return 'running';
  if (input.counts.queuedCount > 0) return 'waiting';
  if (input.mode === 'ready') return input.sourceReady ? 'ready' : 'not_started';
  if (input.mode === 'rebuild') return input.allIndexed ? 'ready' : 'not_started';
  if (input.mode === 'index') {
    if (input.allIndexed) return 'ready';
    return input.parseCompleted ? 'waiting' : 'not_started';
  }
  if (input.mode === 'parse') {
    if (input.sourceFailed) return 'error';
    return input.parseCompleted ? 'ready' : 'not_started';
  }
  return input.parseCompleted ? 'ready' : 'not_started';
}

function errorItemFromSegment(segment: Plain<KnowledgeSegmentDoc>): TrainingErrorItemView {
  return {
    id: String(segment._id),
    sourceId: String(segment.sourceId),
    dataId: String(segment._id),
    chunkIndex: segment.order,
    stage: 'index',
    status: segment.indexStatus === 'rebuild_failed' ? 'rebuild_failed' : 'error',
    error: {
      code: segment.indexErrorCode ?? 'KNOWLEDGE_JOB_FAILED',
      retryable: true,
    },
    editable: true,
    deletable: true,
    version: segment.version,
  };
}

function errorItemFromJob(job: Plain<KnowledgeJobDoc>): TrainingErrorItemView | null {
  if (!['failed', 'dead_letter'].includes(job.status) || job.resourceType !== 'source') {
    return null;
  }
  return {
    id: String(job._id),
    sourceId: job.resourceId,
    dataId: null,
    chunkIndex: null,
    stage: stageOfJob(job),
    status: 'error',
    error: {
      code: typeof job.error?.code === 'string' ? job.error.code : 'KNOWLEDGE_JOB_FAILED',
      retryable: true,
    },
    editable: false,
    deletable: true,
    version: job.version,
  };
}

function encodeOffset(offset: number): string {
  return Buffer.from(JSON.stringify({ offset }), 'utf8').toString('base64url');
}

function decodeOffset(
  raw: string | undefined,
  context: Pick<TenantContext, 'requestId' | 'traceId'>,
): number {
  if (!raw) return 0;
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as {
      offset?: unknown;
    };
    const offset = Number(parsed.offset);
    if (Number.isInteger(offset) && offset >= 0) return offset;
  } catch {
    // Fall through to the stable validation error below.
  }
  throw createKnowledgeError({
    code: 'KNOWLEDGE_VALIDATION_FAILED',
    requestId: context.requestId,
    traceId: context.traceId,
    details: { field: 'cursor', reason: 'invalid_training_cursor' },
  });
}

function limitOf(raw: unknown, context: Pick<TenantContext, 'requestId' | 'traceId'>): number {
  const limit = raw === undefined ? 20 : Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw createKnowledgeError({
      code: 'KNOWLEDGE_VALIDATION_FAILED',
      requestId: context.requestId,
      traceId: context.traceId,
      details: { field: 'limit', minimum: 1, maximum: 100 },
    });
  }
  return limit;
}

export class KnowledgeTrainingStatusRepository implements TrainingProjectionPort {
  private readonly sources: Model<KnowledgeSourceDoc>;
  private readonly segments: Model<KnowledgeSegmentDoc>;
  private readonly jobs: Model<KnowledgeJobDoc>;

  constructor(connection: Connection) {
    const models = registerKnowledgeModels(connection);
    this.sources = models.KnowledgeSource;
    this.segments = models.KnowledgeSegment;
    this.jobs = models.KnowledgeJob;
  }

  private async getSource(sourceId: string, context: TenantContext) {
    const source = await this.sources
      .findOne({
        _id: objectIdOf(sourceId, context, 'sourceId'),
        workspaceId: requireWorkspaceId(context),
        deletedAt: null,
      })
      .lean<Plain<KnowledgeSourceDoc>>();
    if (!source) throw tenantError(context, 'KNOWLEDGE_NOT_FOUND', { sourceId });
    return source;
  }

  private async sourceSegments(sourceId: string, context: TenantContext) {
    return this.segments
      .find({
        workspaceId: requireWorkspaceId(context),
        sourceId: objectIdOf(sourceId, context, 'sourceId'),
        deletedAt: null,
      })
      .sort({ order: 1, _id: 1 })
      .lean<Array<Plain<KnowledgeSegmentDoc>>>();
  }

  private async sourceJobs(
    source: Plain<KnowledgeSourceDoc>,
    segments: ReadonlyArray<Plain<KnowledgeSegmentDoc>>,
    context: TenantContext,
  ) {
    const segmentIds = segments.map((segment) => String(segment._id));
    return this.jobs
      .find({
        workspaceId: requireWorkspaceId(context),
        knowledgeSpaceId: source.knowledgeSpaceId,
        deletedAt: null,
        $or: [
          { resourceType: 'source', resourceId: String(source._id) },
          ...(segmentIds.length > 0
            ? [{ resourceType: 'segment', resourceId: { $in: segmentIds } }]
            : []),
        ],
      })
      .sort({ createdAt: -1 })
      .lean<Array<Plain<KnowledgeJobDoc>>>();
  }

  private errorsOf(input: {
    source: Plain<KnowledgeSourceDoc>;
    segments: ReadonlyArray<Plain<KnowledgeSegmentDoc>>;
    jobs: ReadonlyArray<Plain<KnowledgeJobDoc>>;
  }) {
    const segmentErrors = input.segments
      .filter((segment) =>
        ERROR_SEGMENT_STATUSES.includes(
          segment.indexStatus as (typeof ERROR_SEGMENT_STATUSES)[number],
        ),
      )
      .map(errorItemFromSegment);
    const sourceJobError =
      segmentErrors.length === 0
        ? input.jobs
            .map(errorItemFromJob)
            .find((item): item is TrainingErrorItemView => Boolean(item))
        : undefined;
    return [...(sourceJobError ? [sourceJobError] : []), ...segmentErrors];
  }

  async detail(sourceId: string, context: TenantContext): Promise<TrainingDetailView> {
    const source = await this.getSource(sourceId, context);
    const segments = await this.sourceSegments(sourceId, context);
    const jobs = await this.sourceJobs(source, segments, context);
    const activeJobs = jobs.filter((job) => ACTIVE_JOB_STATUSES.has(job.status));
    const stageJobs =
      source.processingStatus === 'failed' || source.processingStatus === 'partial'
        ? jobs
        : activeJobs;
    const parseCompleted =
      ['indexing', 'ready', 'partial'].includes(source.processingStatus) ||
      jobs.some((job) => job.kind === 'parse' && job.status === 'succeeded');
    const allIndexed =
      segments.length > 0 && segments.every((segment) => segment.indexStatus === 'indexed');
    const totalErrors = this.errorsOf({ source, segments, jobs }).length;
    const modes = configuredModes(source, jobs);
    const stages = modes.map((mode) => {
      const counts = stageCounts(mode, stageJobs, segments);
      return {
        mode,
        status: nextStageStatus({
          mode,
          counts,
          parseCompleted,
          allIndexed,
          sourceReady: source.processingStatus === 'ready',
          sourceFailed: source.processingStatus === 'failed',
        }),
        ...counts,
      } satisfies TrainingStageView;
    });
    return {
      sourceId,
      trainingType: trainingTypeOf(source),
      stages,
      totalErrors,
      trainedCount: segments.filter((segment) => segment.indexStatus === 'indexed').length,
    };
  }

  async sourceErrors(
    sourceId: string,
    query: { cursor?: string; limit?: string | number },
    context: TenantContext,
  ): Promise<TrainingErrorPage<TrainingErrorItemView>> {
    const source = await this.getSource(sourceId, context);
    const segments = await this.sourceSegments(sourceId, context);
    const jobs = await this.sourceJobs(source, segments, context);
    const errors = this.errorsOf({ source, segments, jobs });
    const offset = decodeOffset(query.cursor, context);
    const limit = limitOf(query.limit, context);
    const items = errors.slice(offset, offset + limit);
    const nextOffset = offset + items.length;
    return {
      items,
      pageInfo: {
        nextCursor: nextOffset < errors.length ? encodeOffset(nextOffset) : null,
        hasMore: nextOffset < errors.length,
      },
    };
  }

  async sourceErrorGroups(
    sourceIds: readonly string[],
    context: TenantContext,
    itemLimit = 5,
  ): Promise<TrainingErrorGroupView[]> {
    const groups: TrainingErrorGroupView[] = [];
    for (const sourceId of sourceIds) {
      const source = await this.getSource(sourceId, context);
      const segments = await this.sourceSegments(sourceId, context);
      const jobs = await this.sourceJobs(source, segments, context);
      const errors = this.errorsOf({ source, segments, jobs });
      if (errors.length === 0) continue;
      groups.push({
        source: {
          id: String(source._id),
          name: source.name,
          kind: source.kind,
          processingStatus: source.processingStatus,
        },
        errorCount: errors.length,
        items: errors.slice(0, itemLimit),
        hasMoreItems: errors.length > itemLimit,
        nextItemCursor: errors.length > itemLimit ? encodeOffset(itemLimit) : null,
      });
    }
    return groups;
  }

  async errorSourceCandidates(
    spaceId: string,
    offset: number,
    limit: number,
    context: TenantContext,
  ) {
    const sources = await this.sources
      .find({
        workspaceId: requireWorkspaceId(context),
        knowledgeSpaceId: objectIdOf(spaceId, context, 'spaceId'),
        deletedAt: null,
        processingStatus: { $in: ['partial', 'failed'] },
      })
      .sort({ updatedAt: -1, _id: -1 })
      .skip(offset)
      .limit(limit)
      .lean<Array<Plain<KnowledgeSourceDoc>>>();
    return {
      items: sources.map((source) => ({ id: String(source._id) })),
      nextOffset: offset + sources.length,
    };
  }

  async allErrorIds(sourceId: string, context: TenantContext) {
    const errors = await this.sourceErrors(sourceId, { limit: 100 }, context);
    const items = [...errors.items];
    let cursor = errors.pageInfo.nextCursor ?? undefined;
    while (cursor) {
      const page = await this.sourceErrors(sourceId, { limit: 100, cursor }, context);
      items.push(...page.items);
      cursor = page.pageInfo.nextCursor ?? undefined;
    }
    return items;
  }

  async getSegmentError(segmentId: string, sourceId: string, context: TenantContext) {
    const segment = await this.segments
      .findOne({
        _id: objectIdOf(segmentId, context, 'segmentId'),
        workspaceId: requireWorkspaceId(context),
        sourceId: objectIdOf(sourceId, context, 'sourceId'),
        deletedAt: null,
        indexStatus: { $in: [...ERROR_SEGMENT_STATUSES] },
      })
      .lean<Plain<KnowledgeSegmentDoc>>();
    return segment ? { id: String(segment._id), version: segment.version } : null;
  }

  async getSourceErrorJob(jobId: string, sourceId: string, context: TenantContext) {
    const job = await this.jobs
      .findOne({
        _id: objectIdOf(jobId, context, 'jobId'),
        workspaceId: requireWorkspaceId(context),
        resourceType: 'source',
        resourceId: sourceId,
        status: { $in: ['failed', 'dead_letter'] },
        deletedAt: null,
      })
      .lean<Plain<KnowledgeJobDoc>>();
    return job ? { version: job.version } : null;
  }
}
