import {
  accountUsagePrincipal,
  serviceUsagePrincipal,
  withUsagePrincipal,
  type AttributedTenantContext,
  type TenantContext,
} from '../../packages/service/src/shared/persistence/knowledge/usage-principal';

/** Explicit account identity for integration tests that exercise personal work. */
export function testAccountContext(
  context: TenantContext,
  taskId = context.requestId,
): AttributedTenantContext {
  return withUsagePrincipal(
    context,
    accountUsagePrincipal({
      workspaceId: context.workspaceId,
      accountId: context.accountId ?? 'account:' + context.memberId,
      memberId: context.memberId,
      requestId: context.requestId,
    }),
    taskId,
  );
}

/** Explicit system identity for fixtures that seed model-capable state. */
export function testServiceContext(
  context: TenantContext,
  serviceId = 'test:knowledge-fixtures',
  taskId = context.requestId,
): AttributedTenantContext {
  return withUsagePrincipal(
    context,
    serviceUsagePrincipal({ workspaceId: context.workspaceId, serviceId }),
    taskId,
  );
}
