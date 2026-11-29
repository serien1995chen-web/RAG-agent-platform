import { createKnowledgeError } from '@kb/contracts';
import type { TenantContext } from '../../../shared/persistence/knowledge/tenant';
import { permissionAllows, type PermissionLevel } from '../domain';
import type { AccessPort, CatalogPort, JobPort, OperationPageRequest } from './ports';
import type {
  TrainingErrorGroupView,
  TrainingErrorItemView,
  TrainingErrorPage,
  TrainingProjectionPort,
} from './training.ports';

interface SegmentReindexPort {
  reindex(
    segmentId: string,
    input: {
      reason: 'manual' | 'model_change' | 'synonym_change' | 'repair';
      modelId?: string;
      version: number;
    },
    context: TenantContext,
  ): Promise<Record<string, unknown>>;
}

export interface TrainingRetryResult {
  code?: 'KNOWLEDGE_PARTIAL_SUCCESS';
  requested: number;
  succeeded: number;
  failed: number;
  items: Array<{
    id: string;
    success: boolean;
    code?: string;
    jobId?: string;
  }>;
}

function errorCodeOf(error: unknown): string {
  if (
    typeof error === 'object' &&
    error !== null &&
    'problem' in error &&
    typeof (error as { problem?: { error?: { code?: unknown } } }).problem?.error?.code === 'string'
  ) {
    return String((error as { problem: { error: { code: string } } }).problem.error.code);
  }
  return 'KNOWLEDGE_INTERNAL_ERROR';
}

function decodeOffset(raw: string | undefined, context: TenantContext): number {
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

function encodeOffset(offset: number): string {
  return Buffer.from(JSON.stringify({ offset }), 'utf8').toString('base64url');
}

function normalizedLimit(raw: unknown, context: TenantContext): number {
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

export class KnowledgeTrainingApplication {
  constructor(
    private readonly input: {
      projection: TrainingProjectionPort;
      catalog: CatalogPort;
      access: AccessPort;
      jobs: JobPort;
      segments: SegmentReindexPort;
    },
  ) {}

  private decorateItems(
    items: TrainingErrorItemView[],
    permission: PermissionLevel,
  ): TrainingErrorItemView[] {
    const canWrite = permissionAllows(permission, 'write');
    const canManage = permissionAllows(permission, 'manage');
    return items.map((item) => ({
      ...item,
      error: { ...item.error, retryable: canWrite && item.error.retryable },
      editable: canWrite && item.editable,
      deletable: canManage && item.deletable,
    }));
  }

  private decorateGroups(
    groups: TrainingErrorGroupView[],
    permissionBySource: ReadonlyMap<string, PermissionLevel>,
  ): TrainingErrorGroupView[] {
    return groups.map((group) => {
      const permission = permissionBySource.get(group.source.id) ?? 'read';
      return {
        ...group,
        items: this.decorateItems(group.items, permission),
      };
    });
  }

  async detail(sourceId: string, context: TenantContext) {
    await this.input.catalog.getSource(sourceId, context);
    await this.input.access.assertPermission('source', sourceId, 'read', context);
    return this.input.projection.detail(sourceId, context);
  }

  async sourceErrors(sourceId: string, query: OperationPageRequest, context: TenantContext) {
    await this.input.catalog.getSource(sourceId, context);
    const authorization = await this.input.access.assertPermission(
      'source',
      sourceId,
      'read',
      context,
    );
    const page = await this.input.projection.sourceErrors(sourceId, query, context);
    return {
      ...page,
      items: this.decorateItems(page.items, authorization.effectivePermission),
    };
  }

  async spaceErrors(
    spaceId: string,
    query: OperationPageRequest,
    context: TenantContext,
  ): Promise<TrainingErrorPage<TrainingErrorGroupView>> {
    await this.input.catalog.getSpace(spaceId, context);
    await this.input.access.assertPermission('space', spaceId, 'read', context);
    const limit = normalizedLimit(query.limit, context);
    let offset = decodeOffset(query.cursor, context);
    let exhausted = false;
    const groups: TrainingErrorGroupView[] = [];
    const permissions = new Map<string, PermissionLevel>();

    while (groups.length < limit && !exhausted) {
      const batchSize = Math.max(limit * 2, 20);
      const candidates = await this.input.projection.errorSourceCandidates(
        spaceId,
        offset,
        batchSize,
        context,
      );
      offset = candidates.nextOffset;
      exhausted = candidates.items.length < batchSize;
      for (const source of candidates.items) {
        try {
          const authorization = await this.input.access.assertPermission(
            'source',
            source.id,
            'read',
            context,
          );
          permissions.set(source.id, authorization.effectivePermission);
        } catch {
          continue;
        }
        const grouped = await this.input.projection.sourceErrorGroups([source.id], context, 5);
        groups.push(...this.decorateGroups(grouped, permissions));
        if (groups.length >= limit) break;
      }
    }

    return {
      items: groups,
      pageInfo: {
        nextCursor: exhausted ? null : encodeOffset(offset),
        hasMore: !exhausted,
      },
    };
  }

  async retry(
    sourceId: string,
    requestedIds: readonly string[] | undefined,
    context: TenantContext,
  ): Promise<TrainingRetryResult> {
    await this.input.catalog.getSource(sourceId, context);
    await this.input.access.assertPermission('source', sourceId, 'write', context);
    const available = await this.input.projection.allErrorIds(sourceId, context);
    const availableById = new Map(available.map((item) => [item.id, item]));
    const requested =
      requestedIds && requestedIds.length > 0
        ? [...new Set(requestedIds.map(String))]
        : [...availableById.keys()];
    const items: TrainingRetryResult['items'] = [];

    for (const id of requested) {
      const item = availableById.get(id);
      if (!item) {
        items.push({ id, success: false, code: 'KNOWLEDGE_NOT_FOUND' });
        continue;
      }
      try {
        const segment = await this.input.projection.getSegmentError(id, sourceId, context);
        if (segment) {
          const result = await this.input.segments.reindex(
            segment.id,
            { reason: 'repair', version: segment.version },
            context,
          );
          items.push({
            id,
            success: true,
            jobId: typeof result.jobId === 'string' ? result.jobId : undefined,
          });
          continue;
        }

        const job = await this.input.projection.getSourceErrorJob(id, sourceId, context);
        if (!job) {
          items.push({ id, success: false, code: 'KNOWLEDGE_NOT_FOUND' });
          continue;
        }
        const retried = await this.input.jobs.transition(
          {
            jobId: id,
            expectedVersion: job.version,
            nextStatus: 'queued',
          },
          context,
        );
        items.push({
          id,
          success: true,
          jobId: typeof retried.jobId === 'string' ? retried.jobId : id,
        });
      } catch (error) {
        items.push({ id, success: false, code: errorCodeOf(error) });
      }
    }

    const succeeded = items.filter((item) => item.success).length;
    return {
      ...(succeeded === items.length ? {} : { code: 'KNOWLEDGE_PARTIAL_SUCCESS' }),
      requested: requested.length,
      succeeded,
      failed: items.length - succeeded,
      items,
    };
  }
}
