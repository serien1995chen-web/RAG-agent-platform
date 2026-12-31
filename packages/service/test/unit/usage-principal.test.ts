import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  deriveUsageAttributionKey,
  knowledgeUsageHeaders,
  signKnowledgeUsageAttributionV2,
  verifyKnowledgeUsageAttributionV2,
} from '../../src/modules/knowledge/adapter/s5-usage-attribution';
import {
  accountUsagePrincipal,
  parseUsagePrincipal,
  requireModelAttribution,
  serviceUsagePrincipal,
  withUsagePrincipal,
} from '../../src/shared/persistence/knowledge/usage-principal';
import { tenantContextOf } from '../../src/modules/knowledge/adapter/auth.adapter';
import type { TenantContext } from '../../src/shared/persistence/knowledge/tenant';

const rootSecret = '0123456789abcdef0123456789abcdef';
const account = accountUsagePrincipal({
  workspaceId: 'workspace-a',
  accountId: 'account-a',
  memberId: 'member-a',
  requestId: 'request-a',
});
const service = serviceUsagePrincipal({ workspaceId: 'workspace-a', serviceId: 'knowledge:test' });

describe('immutable usage principals', () => {
  it('matches the shared Knowledge v2 protocol vector', () => {
    expect(
      signKnowledgeUsageAttributionV2({
        rootSecret,
        accountId: 'account-a',
        taskId: 'task-a',
        callId: 'call-a',
        issuedAt: 1_700_000_000_000,
      }).signature,
    ).toBe('DhRRTG3dhZRrQGNxYa372DeA9ZZ9Y9dQUkx-6XcHycY');
  });

  it('signs account task and call together and rejects every mutated binding', () => {
    const claim = signKnowledgeUsageAttributionV2({
      rootSecret,
      accountId: 'account-a',
      taskId: 'task-a',
      callId: 'call-a',
      issuedAt: 1_700_000_000_000,
    });
    expect(verifyKnowledgeUsageAttributionV2(claim, rootSecret)).toBe(true);
    expect(
      verifyKnowledgeUsageAttributionV2({ ...claim, accountId: 'account-b' }, rootSecret),
    ).toBe(false);
    expect(verifyKnowledgeUsageAttributionV2({ ...claim, taskId: 'task-b' }, rootSecret)).toBe(
      false,
    );
    expect(verifyKnowledgeUsageAttributionV2({ ...claim, callId: 'call-b' }, rootSecret)).toBe(
      false,
    );
    const canonical = JSON.stringify([
      2,
      'knowledge',
      claim.accountId,
      claim.taskId,
      claim.callId,
      claim.issuedAt,
    ]);
    const expected = createHmac('sha256', deriveUsageAttributionKey(rootSecret, 'knowledge', 2))
      .update(canonical)
      .digest('base64url');
    expect(claim.signature).toBe(expected);
  });

  it('creates personal and service gateway metadata without mixing identities', () => {
    const personal = knowledgeUsageHeaders({
      rootSecret,
      usagePrincipal: account,
      taskId: 'task-a',
      callId: 'call-a',
      issuedAt: 1,
    });
    expect(personal.callId).toBe('call-a');
    expect(JSON.parse(personal.metadata)).toMatchObject({
      dsh_usage: {
        version: 2,
        producer: 'knowledge',
        accountId: 'account-a',
        taskId: 'task-a',
        callId: 'call-a',
      },
      knowledge_call: { taskId: 'task-a', callId: 'call-a' },
    });
    const system = knowledgeUsageHeaders({
      usagePrincipal: service,
      taskId: 'task-service',
      callId: 'call-service',
    });
    const systemMetadata = JSON.parse(system.metadata) as Record<string, unknown>;
    expect(systemMetadata.dsh_usage).toBeUndefined();
    expect(systemMetadata.knowledge_service).toEqual({
      version: 1,
      serviceId: 'knowledge:test',
      taskId: 'task-service',
      callId: 'call-service',
    });
  });

  it('keeps the system permission identity while carrying the original account', () => {
    const system: TenantContext = {
      workspaceId: 'workspace-a',
      memberId: 'system:knowledge-worker',
      requestId: 'worker:job-a',
      traceId: 'trace',
      scopes: ['knowledge:admin'],
    };
    const attributed = withUsagePrincipal(system, account, 'job-a');
    expect(attributed.memberId).toBe('system:knowledge-worker');
    expect(attributed.scopes).toEqual(['knowledge:admin']);
    expect(requireModelAttribution(attributed)).toEqual({
      usagePrincipal: account,
      taskId: 'job-a',
    });
    expect(() => withUsagePrincipal(system, account, '')).toThrow();
  });

  it('derives personal identity from verified subjects and service identity from service keys', () => {
    const personal = tenantContextOf(
      {
        memberId: 'member-a',
        accountId: 'account-a',
        workspaceIds: ['workspace-a'],
        scopes: [],
        authType: 'jwt',
        isWorkspaceOwner: false,
      },
      'workspace-a',
      'request-a',
      'trace-a',
    );
    expect(personal.usagePrincipal).toEqual(account);
    expect(personal.usageTaskId).toBe('request-a');
    const apiKey = tenantContextOf(
      {
        memberId: 'api-key:key-a',
        workspaceIds: ['workspace-a'],
        scopes: [],
        authType: 'api_key',
        isWorkspaceOwner: false,
        apiKeyId: 'key-a',
      },
      'workspace-a',
      'request-key',
      'trace-key',
    );
    expect(apiKey.usagePrincipal).toEqual(
      serviceUsagePrincipal({ workspaceId: 'workspace-a', serviceId: 'api-key:key-a' }),
    );
    const unverified = tenantContextOf(
      {
        memberId: 'member-unverified',
        workspaceIds: ['workspace-a'],
        scopes: [],
        authType: 'jwt',
        isWorkspaceOwner: true,
      },
      'workspace-a',
      'request-anonymous',
      'trace-anonymous',
    );
    expect(unverified.usagePrincipal).toBeUndefined();
  });

  it('drops service account fields and rejects missing or malformed bindings', () => {
    expect(parseUsagePrincipal({ ...service, accountId: 'forged' })).toEqual(service);
    expect(() => parseUsagePrincipal({ ...service, version: 2 })).toThrow();
    expect(() => parseUsagePrincipal({ ...account, accountId: '' })).toThrow();
    const missing: TenantContext = {
      workspaceId: 'workspace-a',
      memberId: 'system:worker',
      requestId: 'r',
      traceId: 't',
      scopes: [],
    };
    expect(() => requireModelAttribution(missing)).toThrow();
  });
});
