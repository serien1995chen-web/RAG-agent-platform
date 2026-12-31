import { createKnowledgeError } from '@kb/contracts';
import { withUsagePrincipal, type S06ProcessingApplication, type TenantContext } from '@kb/service';

export type KnowledgeQueueOutcome = 'succeeded' | 'retry' | 'dead_letter';

export interface S06QueuePayload {
  outboxEventId: string;
  eventKey: string;
  workspaceId: string;
}

export class S06JobHandlers {
  constructor(
    private readonly processing: S06ProcessingApplication,
    private readonly loadUsagePrincipal: (workspaceId: string, jobId: string) => Promise<unknown>,
  ) {}

  private context(payload: S06QueuePayload, workerId: string): TenantContext {
    if (
      typeof payload.workspaceId !== 'string' ||
      payload.workspaceId.length === 0 ||
      typeof payload.outboxEventId !== 'string' ||
      !/^[a-f0-9]{24}$/.test(payload.outboxEventId)
    ) {
      throw createKnowledgeError({
        code: 'KNOWLEDGE_VALIDATION_FAILED',
        requestId: `worker:${workerId}`,
        traceId: `worker:${workerId}`,
        details: { reason: 'invalid_queue_payload' },
      });
    }
    return {
      workspaceId: payload.workspaceId,
      memberId: 'system:knowledge-worker',
      requestId: `worker:${payload.outboxEventId}`,
      traceId: `worker:${workerId}`,
      scopes: ['knowledge:admin'],
      isWorkspaceOwner: false,
    };
  }

  private async attributed(
    context: TenantContext,
    workspaceId: string,
    jobId: string,
  ): Promise<TenantContext> {
    if (!/^[a-f0-9]{24}$/.test(jobId)) return context;
    const persisted = await this.loadUsagePrincipal(workspaceId, jobId);
    if (persisted === null || persisted === undefined) return context;
    return withUsagePrincipal(context, persisted, jobId);
  }

  async import(payload: S06QueuePayload, workerId: string): Promise<KnowledgeQueueOutcome> {
    const systemContext = this.context(payload, workerId);
    const event = await this.processing.hydrateOutbox(payload.outboxEventId, systemContext);
    const context = await this.attributed(
      systemContext,
      event.workspaceId,
      String(event.payload.parentJobId ?? event.aggregateId ?? ''),
    );
    return this.processing.handleImport(payload.outboxEventId, workerId, context);
  }

  async queue(
    queue:
      | 'knowledge-parse'
      | 'knowledge-segment'
      | 'knowledge-qa'
      | 'knowledge-ocr'
      | 'knowledge-caption'
      | 'knowledge-embed'
      | 'knowledge-index'
      | 'knowledge-rebuild'
      | 'knowledge-sync'
      | 'knowledge-delete'
      | 'knowledge-outbox'
      | 'knowledge-cleanup',
    payload: S06QueuePayload,
    workerId: string,
  ): Promise<KnowledgeQueueOutcome> {
    const systemContext = this.context(payload, workerId);
    const event = await this.processing.hydrateOutbox(payload.outboxEventId, systemContext);
    if (event.workspaceId !== payload.workspaceId) {
      throw createKnowledgeError({
        code: 'KNOWLEDGE_FORBIDDEN',
        requestId: systemContext.requestId,
        traceId: systemContext.traceId,
        details: { reason: 'queue_workspace_mismatch' },
      });
    }
    if (event.payload.queue !== queue) {
      throw createKnowledgeError({
        code: 'KNOWLEDGE_VALIDATION_FAILED',
        requestId: systemContext.requestId,
        traceId: systemContext.traceId,
        details: { field: 'outbox.payload.queue', expected: queue, actual: event.payload.queue },
      });
    }
    const jobId = String(event.payload.jobId ?? '');
    if (!/^[a-f0-9]{24}$/.test(jobId)) {
      throw createKnowledgeError({
        code: 'KNOWLEDGE_VALIDATION_FAILED',
        requestId: systemContext.requestId,
        traceId: systemContext.traceId,
        details: { field: 'outbox.payload.jobId' },
      });
    }
    const context = await this.attributed(systemContext, event.workspaceId, jobId);
    return this.processing.handleQueue(queue, jobId, workerId, context);
  }
}
