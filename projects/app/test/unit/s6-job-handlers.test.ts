import { describe, expect, it, vi } from 'vitest';
import type { S06ProcessingApplication } from '@kb/service';
import { accountUsagePrincipal } from '@kb/service';
import { S06JobHandlers } from '../../src/runtime/s06-job-handlers';

const workspaceId = 'ws_s6_handler';
const outboxEventId = '64b1fce0b0e84a7bb2e8cbe9';

describe('S6 worker handlers', () => {
  it('rejects malformed or missing queue payload identity before hydration', async () => {
    const processing = {
      hydrateOutbox: vi.fn(),
      handleImport: vi.fn(),
      handleQueue: vi.fn(),
    } as unknown as S06ProcessingApplication;
    const handlers = new S06JobHandlers(processing, async () => null);
    await expect(
      handlers.import({ workspaceId: '', eventKey: 'event', outboxEventId }, 'worker-1'),
    ).rejects.toMatchObject({
      problem: { error: { code: 'KNOWLEDGE_VALIDATION_FAILED' } },
    });
    await expect(
      handlers.import(
        { workspaceId, eventKey: 'event', outboxEventId: 'not-an-object-id' },
        'worker-1',
      ),
    ).rejects.toMatchObject({
      problem: { error: { code: 'KNOWLEDGE_VALIDATION_FAILED' } },
    });
    expect(processing.hydrateOutbox).not.toHaveBeenCalled();
    expect(processing.handleImport).not.toHaveBeenCalled();
  });

  it('L1-B13-A-TRAIN-002-N02 rejects a hydrated Outbox event without a canonical jobId', async () => {
    const processing = {
      hydrateOutbox: vi.fn(async () => ({
        eventType: 'index.job.queued',
        eventKey: 'event',
        aggregateId: outboxEventId,
        payload: { queue: 'knowledge-index' },
        workspaceId,
      })),
      handleImport: vi.fn(),
      handleQueue: vi.fn(),
    } as unknown as S06ProcessingApplication;
    const handlers = new S06JobHandlers(processing, async () => null);
    await expect(
      handlers.queue(
        'knowledge-index',
        { workspaceId, eventKey: 'event', outboxEventId },
        'worker-1',
      ),
    ).rejects.toMatchObject({
      problem: { error: { code: 'KNOWLEDGE_VALIDATION_FAILED' } },
    });
    expect(processing.handleQueue).not.toHaveBeenCalled();
  });

  it('L1-B13-A-TRAIN-002-N06 rejects an Outbox event delivered to a different canonical queue', async () => {
    const processing = {
      hydrateOutbox: vi.fn(async () => ({
        eventType: 'index.job.queued',
        eventKey: 'event',
        aggregateId: outboxEventId,
        payload: { jobId: outboxEventId, queue: 'knowledge-index' },
        workspaceId,
      })),
      handleImport: vi.fn(),
      handleQueue: vi.fn(),
    } as unknown as S06ProcessingApplication;
    const handlers = new S06JobHandlers(processing, async () => null);
    await expect(
      handlers.queue(
        'knowledge-parse',
        { workspaceId, eventKey: 'event', outboxEventId },
        'worker-1',
      ),
    ).rejects.toMatchObject({
      problem: { error: { code: 'KNOWLEDGE_VALIDATION_FAILED' } },
    });
    expect(processing.handleQueue).not.toHaveBeenCalled();
  });

  it('rejects a hydrated Outbox event from another workspace', async () => {
    const processing = {
      hydrateOutbox: vi.fn(async () => ({
        eventType: 'index.job.queued',
        eventKey: 'event',
        aggregateId: outboxEventId,
        payload: { jobId: outboxEventId },
        workspaceId: 'ws_other',
      })),
      handleImport: vi.fn(),
      handleQueue: vi.fn(),
    } as unknown as S06ProcessingApplication;
    const handlers = new S06JobHandlers(processing, async () => null);
    await expect(
      handlers.queue(
        'knowledge-index',
        { workspaceId, eventKey: 'event', outboxEventId },
        'worker-1',
      ),
    ).rejects.toMatchObject({
      problem: { error: { code: 'KNOWLEDGE_FORBIDDEN' } },
    });
    expect(processing.handleQueue).not.toHaveBeenCalled();
  });

  it('restores the original account without replacing the system worker identity', async () => {
    const principal = accountUsagePrincipal({
      workspaceId,
      accountId: 'account-original',
      memberId: 'member-original',
      requestId: 'request-original',
    });
    const handleQueue = vi.fn(async () => 'succeeded' as const);
    const processing = {
      hydrateOutbox: vi.fn(async () => ({
        eventType: 'index.job.queued',
        eventKey: 'event',
        aggregateId: outboxEventId,
        payload: { jobId: outboxEventId, queue: 'knowledge-index' },
        workspaceId,
      })),
      handleImport: vi.fn(),
      handleQueue,
    } as unknown as S06ProcessingApplication;
    const load = vi.fn(async () => principal);
    const handlers = new S06JobHandlers(processing, load);
    await handlers.queue(
      'knowledge-index',
      { workspaceId, eventKey: 'event', outboxEventId },
      'worker-1',
    );
    expect(load).toHaveBeenCalledWith(workspaceId, outboxEventId);
    const passed = (handleQueue.mock.calls[0] as unknown[])[3] as Record<string, unknown>;
    expect(passed).toMatchObject({
      memberId: 'system:knowledge-worker',
      scopes: ['knowledge:admin'],
      usagePrincipal: principal,
      usageTaskId: outboxEventId,
    });
  });
});
