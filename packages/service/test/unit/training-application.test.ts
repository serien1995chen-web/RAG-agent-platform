import { describe, expect, it, vi } from 'vitest';
import { KnowledgeTrainingApplication } from '../../src/modules/knowledge/application/training.application';
import type { TrainingErrorItemView } from '../../src/modules/knowledge/application/training.ports';
import type { TenantContext } from '../../src/shared/persistence/knowledge/tenant';

const context = {
  workspaceId: 'ws_training_test',
  memberId: 'mem_training_test',
  requestId: 'req_training_test',
  traceId: 'trace_training_test',
  scopes: ['knowledge:read', 'knowledge:write'],
} as TenantContext;

const segmentError: TrainingErrorItemView = {
  id: '65f1e5b2a1c9d4b7e8f09801',
  sourceId: '65f1e5b2a1c9d4b7e8f09800',
  dataId: '65f1e5b2a1c9d4b7e8f09801',
  chunkIndex: 2,
  stage: 'index',
  status: 'error',
  error: { code: 'KNOWLEDGE_MODEL_FAILED', retryable: true },
  editable: true,
  deletable: true,
  version: 4,
};

const jobError: TrainingErrorItemView = {
  ...segmentError,
  id: '65f1e5b2a1c9d4b7e8f09802',
  dataId: null,
  chunkIndex: null,
  stage: 'parse',
  editable: false,
};

describe('KnowledgeTrainingApplication', () => {
  it('retries segment errors through real reindex jobs and source errors through job requeue', async () => {
    const reindex = vi.fn().mockResolvedValue({ jobId: 'new-index-job' });
    const transition = vi.fn().mockResolvedValue({ jobId: jobError.id });
    const application = new KnowledgeTrainingApplication({
      projection: {
        allErrorIds: vi.fn().mockResolvedValue([segmentError, jobError]),
        getSegmentError: vi.fn(async (id: string) =>
          id === segmentError.id ? { id, version: 4 } : null,
        ),
        getSourceErrorJob: vi.fn(async (id: string) =>
          id === jobError.id ? { version: 7 } : null,
        ),
      } as never,
      catalog: {
        getSource: vi.fn().mockResolvedValue({ id: segmentError.sourceId }),
      } as never,
      access: {
        assertPermission: vi.fn().mockResolvedValue({ effectivePermission: 'owner' }),
      } as never,
      jobs: { transition } as never,
      segments: { reindex } as never,
    });

    const result = await application.retry(segmentError.sourceId, undefined, context);

    expect(result).toMatchObject({ requested: 2, succeeded: 2, failed: 0 });
    expect(reindex).toHaveBeenCalledWith(
      segmentError.id,
      { reason: 'repair', version: 4 },
      context,
    );
    expect(transition).toHaveBeenCalledWith(
      { jobId: jobError.id, expectedVersion: 7, nextStatus: 'queued' },
      context,
    );
  });

  it('marks edit/delete capabilities from the effective source permission', async () => {
    const application = new KnowledgeTrainingApplication({
      projection: {
        sourceErrors: vi.fn().mockResolvedValue({
          items: [segmentError],
          pageInfo: { nextCursor: null, hasMore: false },
        }),
      } as never,
      catalog: { getSource: vi.fn().mockResolvedValue({ id: segmentError.sourceId }) } as never,
      access: {
        assertPermission: vi.fn().mockResolvedValue({ effectivePermission: 'read' }),
      } as never,
      jobs: {} as never,
      segments: {} as never,
    });

    const page = await application.sourceErrors(segmentError.sourceId, {}, context);

    expect(page.items[0]).toMatchObject({
      editable: false,
      deletable: false,
      error: { retryable: false },
    });
  });
});
