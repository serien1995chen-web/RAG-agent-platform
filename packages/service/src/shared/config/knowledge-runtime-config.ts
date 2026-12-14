import { readFileSync } from 'node:fs';
import { createKnowledgeError } from '@kb/contracts';
import { z } from 'zod';
import { ConfigValidationException } from './config-error';
import {
  loadS10PricingProfile,
  loadS10QuotaProfile,
  type S10PricingProfile,
  type S10QuotaProfile,
} from './s10-profiles';

const EnvironmentSchema = z.object({
  KB_ENV: z.enum(['development', 'test', 'production']).default('production'),
  NODE_ENV: z.string().optional(),
  KB_APP_WORKER_MODE: z.enum(['all', 'http', 'worker']).default('all'),
  KB_PORT: z.coerce.number().int().min(1).max(65535).default(3010),
  KB_INSTANCE_ID: z.string().min(1).max(128).default('knowledge-1'),
  KB_WORKER_READY_FILE: z.string().trim().min(1).default('/tmp/knowledge-worker-ready'),
  KB_MONGO_URI: z.string().min(1),
  KB_REDIS_URL: z.string().min(1),
  KB_REDIS_PREFIX: z
    .string()
    .trim()
    .max(120)
    .regex(
      /^[A-Za-z0-9_.:-]*$/,
      'must contain only letters, numbers, dot, colon, underscore or dash',
    )
    .default(''),
  KB_PG_URL: z.string().min(1),
  KB_S3_VENDOR: z.enum(['minio', 'aws-s3', 'r2', 'cos', 'oss']).default('minio'),
  KB_S3_ENDPOINT: z.string().url(),
  KB_S3_REGION: z.string().min(1).default('us-east-1'),
  KB_S3_BUCKET: z.string().min(1),
  KB_S3_ACCESS_KEY_REF: z.string().min(1),
  KB_S3_SECRET_KEY_REF: z.string().min(1),
  KB_FILE_PUBLIC_BASE_URL: z.string().url().default('http://127.0.0.1:3010'),
  KB_FILE_TICKET_SECRET_REF: z.string().min(1).default('env:KB_FILE_TICKET_SECRET'),
  KB_CREDENTIAL_ENCRYPTION_KEY_REF: z.string().min(1).default('env:KB_CREDENTIAL_ENCRYPTION_KEY'),
  KB_AUTH_MODE: z.enum(['mock', 'iam', 'dsh']).default('mock'),
  KB_MOCK_AUTH_TOKEN: z.string().min(16).optional(),
  KB_MOCK_WORKSPACE_ID: z.string().min(1).max(64).optional(),
  KB_MOCK_MEMBER_ID: z.string().min(1).max(128).optional(),
  KB_MOCK_MEMBER_IDS: z.string().optional(),
  KB_CONSOLE_DIRECTORY_FILE: z.string().trim().min(1).optional(),
  KB_MOCK_SCOPES: z.string().default('knowledge:read,knowledge:write,knowledge:manage'),
  KB_MOCK_WORKSPACE_OWNER: z.enum(['true', 'false']).default('false'),
  KB_DSH_BRIDGE_SECRET_FILE: z.string().trim().min(1).optional(),
  KB_DSH_CLOCK_SKEW_SECONDS: z.coerce.number().int().min(0).max(300).default(30),
  KB_BOOTSTRAP_TEAM_OWNER_MEMBER_ID: z.string().trim().min(1).max(128).optional(),
  KB_BOOTSTRAP_AUTO_OWNER: z.enum(['true', 'false']).default('false'),
  API_KEY_HMAC_SECRET_FILE: z.string().trim().min(1).optional(),
  KB_USAGE_PRICING_PROFILE: z.enum(['zero-v1', 'fixture-v1']).optional(),
  KB_USAGE_PRICING_PROFILE_FILE: z.string().trim().min(1).optional(),
  KB_QUOTA_PROFILE: z.enum(['free-v1', 's11-perf-v1']).optional(),
  KB_QUOTA_PROFILE_FILE: z.string().trim().min(1).optional(),
  USAGE_INGEST_URL: z.string().url().optional(),
  USAGE_SNAPSHOT_URL: z.string().url().optional(),
  USAGE_SERVICE_TOKEN_FILE: z.string().trim().min(1).optional(),
  KB_EXTERNAL_MODEL_MODE: z.enum(['mock', 'real']).default('mock'),
  KB_EXTERNAL_OCR_MODE: z.enum(['mock', 'real']).default('mock'),
  KB_EXTERNAL_CONNECTOR_MODE: z.enum(['mock', 'real']).default('mock'),
  KB_DEFAULT_OCR_PROVIDER: z.enum(['textin', 'somark', 'doc2x']).default('textin'),
  KB_DEFAULT_OCR_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(600_000).default(120_000),
  S11_SCOPE_PROFILE: z.enum(['canonical-v1', 'knowledge-usability-v1']).default('canonical-v1'),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().trim().url().optional(),
  ),
  KB_LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
});

export interface KnowledgeMockAuthConfig {
  token: string;
  workspaceId: string;
  memberId: string;
  workspaceMemberIds?: string[];
  scopes: string[];
  isWorkspaceOwner: boolean;
}

export interface KnowledgeRuntimeConfig {
  environment: 'development' | 'test' | 'production';
  workerMode: 'all' | 'http' | 'worker';
  port: number;
  instanceId: string;
  workerReadyFile: string;
  mongoUri: string;
  redisUrl: string;
  redisPrefix: string;
  queuePrefix: string;
  pgUrl: string;
  s3: {
    provider: 'minio' | 'aws-s3' | 'r2' | 'cos' | 'oss';
    endpoint: string;
    region: string;
    bucket: string;
    accessKeyRef: string;
    secretKeyRef: string;
    credentialRefs: string[];
  };
  filePublicBaseUrl: string;
  fileTicketSecretRef: string;
  credentialEncryptionKeyRef: string;
  auth:
    | { mode: 'mock'; fixture: KnowledgeMockAuthConfig }
    | { mode: 'iam' }
    | { mode: 'dsh'; secret: string; clockSkewSeconds: number }
    | { mode: 'disabled' };
  teamBootstrap?: {
    ownerMemberId?: string;
    autoOwner: boolean;
  };
  consoleDirectoryFile?: string;
  s10: {
    apiKeyHmacSecret: string;
    apiKeyHmacConfigured: boolean;
    pricing: S10PricingProfile;
    quota: S10QuotaProfile;
    sharedUsage?: {
      ingestUrl?: string;
      snapshotUrl?: string;
      token: string;
    };
  };
  externalModes: {
    model: 'mock' | 'real';
    ocr: 'mock' | 'real';
    connector: 'mock' | 'real';
  };
  defaultOcr: {
    provider: 'textin' | 'somark' | 'doc2x';
    timeoutMs: number;
  };
  scopeProfile?: 'canonical-v1' | 'knowledge-usability-v1';
  otelEndpoint?: string;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
}

export function loadKnowledgeRuntimeConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): KnowledgeRuntimeConfig {
  const parsed = EnvironmentSchema.safeParse(env);
  if (!parsed.success) {
    throw createKnowledgeError({
      code: 'KNOWLEDGE_INTERNAL_ERROR',
      requestId: 'config',
      traceId: 'config',
      details: {
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      },
    });
  }
  const data = parsed.data;
  if (data.KB_USAGE_PRICING_PROFILE && data.KB_USAGE_PRICING_PROFILE_FILE) {
    throw new ConfigValidationException(['KB_USAGE_PRICING_PROFILE 与文件不得同时配置']);
  }
  if (data.KB_QUOTA_PROFILE && data.KB_QUOTA_PROFILE_FILE) {
    throw new ConfigValidationException(['KB_QUOTA_PROFILE 与文件不得同时配置']);
  }
  const sharedUsageRequested = Boolean(data.USAGE_INGEST_URL || data.USAGE_SNAPSHOT_URL);
  if (sharedUsageRequested && !data.USAGE_SERVICE_TOKEN_FILE) {
    throw new ConfigValidationException([
      'USAGE_INGEST_URL/USAGE_SNAPSHOT_URL 配置时必须配置 USAGE_SERVICE_TOKEN_FILE',
    ]);
  }
  if (!data.API_KEY_HMAC_SECRET_FILE) {
    throw new ConfigValidationException(['API_KEY_HMAC_SECRET_FILE 未配置']);
  }
  let apiKeyHmacSecret: string;
  try {
    apiKeyHmacSecret = readFileSync(data.API_KEY_HMAC_SECRET_FILE, 'utf8').trim();
  } catch {
    throw new ConfigValidationException(['API_KEY_HMAC_SECRET_FILE 文件不可读']);
  }
  if (Buffer.byteLength(apiKeyHmacSecret, 'utf8') < 32) {
    throw new ConfigValidationException(['API_KEY_HMAC_SECRET_FILE 内容少于 32 bytes']);
  }
  let sharedUsageToken: string | undefined;
  if (sharedUsageRequested) {
    try {
      sharedUsageToken = readFileSync(data.USAGE_SERVICE_TOKEN_FILE!, 'utf8').trim();
    } catch {
      throw new ConfigValidationException(['USAGE_SERVICE_TOKEN_FILE 文件不可读']);
    }
    if (sharedUsageToken.length === 0) {
      throw new ConfigValidationException(['USAGE_SERVICE_TOKEN_FILE 内容为空']);
    }
  }
  const pricing = loadS10PricingProfile(env);
  const quota = loadS10QuotaProfile(env);
  const fixtureFields = [
    data.KB_MOCK_AUTH_TOKEN,
    data.KB_MOCK_WORKSPACE_ID,
    data.KB_MOCK_MEMBER_ID,
  ];
  const fixtureComplete = fixtureFields.every((value) => value !== undefined);
  const configuredWorkspaceMemberIds = [
    ...new Set(
      (data.KB_MOCK_MEMBER_IDS ?? '')
        .split(',')
        .map((memberId) => memberId.trim())
        .filter(Boolean),
    ),
  ];
  let dshSecret: string | undefined;
  if (data.KB_AUTH_MODE === 'dsh') {
    if (!data.KB_DSH_BRIDGE_SECRET_FILE) {
      throw new ConfigValidationException([
        'KB_AUTH_MODE=dsh 时必须配置 KB_DSH_BRIDGE_SECRET_FILE',
      ]);
    }
    try {
      dshSecret = readFileSync(data.KB_DSH_BRIDGE_SECRET_FILE, 'utf8').trim();
    } catch {
      throw new ConfigValidationException(['KB_DSH_BRIDGE_SECRET_FILE 文件不可读']);
    }
    if (Buffer.byteLength(dshSecret, 'utf8') < 32) {
      throw new ConfigValidationException(['KB_DSH_BRIDGE_SECRET_FILE 内容少于 32 bytes']);
    }
  }
  const auth =
    data.KB_AUTH_MODE === 'iam'
      ? ({ mode: 'iam' } as const)
      : data.KB_AUTH_MODE === 'dsh'
        ? ({
            mode: 'dsh',
            secret: dshSecret!,
            clockSkewSeconds: data.KB_DSH_CLOCK_SKEW_SECONDS,
          } as const)
        : fixtureComplete
          ? ({
              mode: 'mock',
              fixture: {
                token: data.KB_MOCK_AUTH_TOKEN!,
                workspaceId: data.KB_MOCK_WORKSPACE_ID!,
                memberId: data.KB_MOCK_MEMBER_ID!,
                ...(configuredWorkspaceMemberIds.length > 0
                  ? {
                      workspaceMemberIds: [
                        ...new Set([data.KB_MOCK_MEMBER_ID!, ...configuredWorkspaceMemberIds]),
                      ],
                    }
                  : {}),
                scopes: data.KB_MOCK_SCOPES.split(',')
                  .map((scope) => scope.trim())
                  .filter(Boolean),
                isWorkspaceOwner: data.KB_MOCK_WORKSPACE_OWNER === 'true',
              },
            } as const)
          : ({ mode: 'disabled' } as const);

  return {
    environment: data.KB_ENV,
    workerMode: data.KB_APP_WORKER_MODE,
    port: data.KB_PORT,
    instanceId: data.KB_INSTANCE_ID,
    workerReadyFile: data.KB_WORKER_READY_FILE,
    mongoUri: data.KB_MONGO_URI,
    redisUrl: data.KB_REDIS_URL,
    redisPrefix: data.KB_REDIS_PREFIX,
    queuePrefix: data.KB_REDIS_PREFIX ? `${data.KB_REDIS_PREFIX}:bull` : 'bull',
    pgUrl: data.KB_PG_URL,
    s3: {
      provider: data.KB_S3_VENDOR,
      endpoint: data.KB_S3_ENDPOINT,
      region: data.KB_S3_REGION,
      bucket: data.KB_S3_BUCKET,
      accessKeyRef: data.KB_S3_ACCESS_KEY_REF,
      secretKeyRef: data.KB_S3_SECRET_KEY_REF,
      credentialRefs: [data.KB_S3_ACCESS_KEY_REF, data.KB_S3_SECRET_KEY_REF],
    },
    filePublicBaseUrl: data.KB_FILE_PUBLIC_BASE_URL,
    fileTicketSecretRef: data.KB_FILE_TICKET_SECRET_REF,
    credentialEncryptionKeyRef: data.KB_CREDENTIAL_ENCRYPTION_KEY_REF,
    auth,
    ...(data.KB_BOOTSTRAP_TEAM_OWNER_MEMBER_ID || data.KB_BOOTSTRAP_AUTO_OWNER === 'true'
      ? {
          teamBootstrap: {
            ...(data.KB_BOOTSTRAP_TEAM_OWNER_MEMBER_ID
              ? { ownerMemberId: data.KB_BOOTSTRAP_TEAM_OWNER_MEMBER_ID }
              : {}),
            autoOwner: data.KB_BOOTSTRAP_AUTO_OWNER === 'true',
          },
        }
      : {}),
    ...(data.KB_CONSOLE_DIRECTORY_FILE
      ? { consoleDirectoryFile: data.KB_CONSOLE_DIRECTORY_FILE }
      : {}),
    s10: {
      apiKeyHmacSecret,
      apiKeyHmacConfigured: true,
      pricing,
      quota,
      ...(sharedUsageRequested
        ? {
            sharedUsage: {
              ...(data.USAGE_INGEST_URL ? { ingestUrl: data.USAGE_INGEST_URL } : {}),
              ...(data.USAGE_SNAPSHOT_URL ? { snapshotUrl: data.USAGE_SNAPSHOT_URL } : {}),
              token: sharedUsageToken!,
            },
          }
        : {}),
    },
    externalModes: {
      model: data.KB_EXTERNAL_MODEL_MODE,
      ocr: data.KB_EXTERNAL_OCR_MODE,
      connector: data.KB_EXTERNAL_CONNECTOR_MODE,
    },
    defaultOcr: {
      provider: data.KB_DEFAULT_OCR_PROVIDER,
      timeoutMs: data.KB_DEFAULT_OCR_TIMEOUT_MS,
    },
    scopeProfile: data.S11_SCOPE_PROFILE,
    ...(data.OTEL_EXPORTER_OTLP_ENDPOINT ? { otelEndpoint: data.OTEL_EXPORTER_OTLP_ENDPOINT } : {}),
    logLevel: data.KB_LOG_LEVEL,
  };
}
