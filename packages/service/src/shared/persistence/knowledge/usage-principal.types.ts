export const USAGE_PRINCIPAL_SCHEMA_VERSION = 1 as const;

export interface UsagePrincipalBase {
  readonly version: 1;
  readonly workspaceId: string;
}

export interface AccountUsagePrincipal extends UsagePrincipalBase {
  readonly kind: 'account';
  readonly accountId: string;
  readonly memberId: string;
  readonly requestId: string;
}

export interface ServiceUsagePrincipal extends UsagePrincipalBase {
  readonly kind: 'service';
  readonly serviceId: string;
}

/** Immutable identity used for model-usage attribution. */
export type UsagePrincipal = AccountUsagePrincipal | ServiceUsagePrincipal;
