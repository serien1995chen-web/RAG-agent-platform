import { randomUUID } from 'node:crypto';
import {
  KnowledgeSkillRepository,
  SKILL_CATEGORIES,
  SkillRepositoryError,
  createKnowledgeMongoConnection,
  loadKnowledgeRuntimeConfig,
  verifyConsoleSession,
  verifyDshAssertion,
} from '@kb/service';
import JSZip from 'jszip';
import type { NextApiRequest, NextApiResponse } from 'next';

export const config = {
  api: {
    bodyParser: {
      sizeLimit: '8mb',
    },
  },
};

function first(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
}

function body(request: NextApiRequest): Record<string, unknown> {
  if (!request.body || typeof request.body !== 'object' || Array.isArray(request.body)) {
    throw new SkillRepositoryError(400, 'SKILL_VALIDATION_FAILED', '请求内容必须是对象');
  }
  return request.body as Record<string, unknown>;
}

function skillId(value: unknown): string {
  const id = typeof value === 'string' ? value.trim() : '';
  if (!/^skill_[A-Za-z0-9_-]{1,120}$/u.test(id)) {
    throw new SkillRepositoryError(400, 'SKILL_VALIDATION_FAILED', '技能 ID 不合法');
  }
  return id;
}

function enabled(value: unknown): boolean {
  if (typeof value !== 'boolean') {
    throw new SkillRepositoryError(400, 'SKILL_VALIDATION_FAILED', '开关状态必须是布尔值');
  }
  return value;
}

function version(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new SkillRepositoryError(400, 'SKILL_VALIDATION_FAILED', '版本号不合法');
  }
  return value;
}

export async function filesFromArchive(
  value: unknown,
): Promise<Array<{ path: string; contentBase64: string }>> {
  if (typeof value !== 'string' || value.length === 0 || value.length > 8_000_000) {
    throw new SkillRepositoryError(400, 'SKILL_VALIDATION_FAILED', '技能压缩包不合法');
  }
  let archive: JSZip;
  try {
    archive = await JSZip.loadAsync(Buffer.from(value, 'base64'), { checkCRC32: true });
  } catch {
    throw new SkillRepositoryError(400, 'SKILL_VALIDATION_FAILED', '无法读取技能压缩包');
  }
  const entries = Object.values(archive.files).filter(
    (entry) =>
      !entry.dir && !entry.name.startsWith('__MACOSX/') && !entry.name.endsWith('/.DS_Store'),
  );
  if (entries.length === 0 || entries.length > 100) {
    throw new SkillRepositoryError(400, 'SKILL_VALIDATION_FAILED', '压缩包中的文件数量不合法');
  }
  let declaredBytes = 0;
  for (const entry of entries) {
    if (
      typeof entry.unixPermissions === 'number' &&
      (entry.unixPermissions & 0o170000) === 0o120000
    ) {
      throw new SkillRepositoryError(400, 'SKILL_VALIDATION_FAILED', '压缩包不能包含符号链接');
    }
    const compressed = entry as JSZip.JSZipObject & {
      _data?: { uncompressedSize?: number };
    };
    declaredBytes += compressed._data?.uncompressedSize ?? 0;
  }
  if (declaredBytes > 5_242_880) {
    throw new SkillRepositoryError(400, 'SKILL_VALIDATION_FAILED', '压缩包解压后超过大小限制');
  }
  const files = await Promise.all(
    entries.map(async (entry) => ({
      path: entry.name.replaceAll('\\', '/'),
      contentBase64: (await entry.async('nodebuffer')).toString('base64'),
    })),
  );
  const hasRoot = files.some((file) => file.path.toLowerCase() === 'skill.md');
  if (!hasRoot) {
    const roots = new Set(
      files
        .filter((file) => file.path.toLowerCase().endsWith('/skill.md'))
        .map((file) => file.path.split('/')[0]),
    );
    if (roots.size === 1) {
      const [root] = roots;
      const prefix = `${root}/`;
      if (files.every((file) => file.path.startsWith(prefix))) {
        return files.map((file) => ({ ...file, path: file.path.slice(prefix.length) }));
      }
    }
  }
  return files;
}

export default async function handler(
  request: NextApiRequest,
  response: NextApiResponse,
): Promise<void> {
  response.setHeader('Cache-Control', 'no-store');
  const requestId = randomUUID();
  let connection: Awaited<ReturnType<typeof createKnowledgeMongoConnection>> | undefined;
  try {
    const runtime = loadKnowledgeRuntimeConfig();
    const authorization = first(request.headers.authorization);
    let actor: { workspaceId: string; accountId: string };
    let serviceAuthenticated = false;
    if (authorization.startsWith('Bearer ') && runtime.auth.mode === 'dsh') {
      const auth = runtime.auth;
      const claims = verifyDshAssertion(
        authorization.slice('Bearer '.length).trim(),
        auth.secret,
        Date.now(),
        auth.clockSkewSeconds,
      );
      const workspaceId = first(request.headers['x-workspace-id']);
      if (!claims || workspaceId !== claims.teamId) {
        throw new SkillRepositoryError(401, 'SKILL_AUTH_REQUIRED', 'Harness 账号凭据无效');
      }
      actor = { workspaceId, accountId: claims.accountId };
      serviceAuthenticated = true;
    } else {
      const token = request.cookies.kb_console_session;
      const sessionSecret =
        runtime.auth.mode === 'dsh'
          ? runtime.auth.secret
          : runtime.auth.mode === 'mock'
            ? runtime.auth.fixture.token
            : null;
      const session = token && sessionSecret ? verifyConsoleSession(token, sessionSecret) : null;
      if (!session) {
        throw new SkillRepositoryError(401, 'SKILL_AUTH_REQUIRED', '请先登录后再管理技能');
      }
      actor = {
        workspaceId: session.workspaceId,
        accountId: session.accountId ?? session.memberId,
      };
    }

    connection = await createKnowledgeMongoConnection(runtime.mongoUri);
    const repository = new KnowledgeSkillRepository(connection);
    const path = (request.query.path as string[] | undefined) ?? [];
    const operation = path.join('/');
    let data: unknown;
    if (request.method === 'GET' && operation === 'catalog') {
      data = await repository.listCatalog(actor, {
        category: first(request.query.category) || undefined,
        query: first(request.query.q) || undefined,
      });
    } else if (request.method === 'GET' && operation === 'market/installed') {
      data = await repository.listInstalled(actor);
    } else if (request.method === 'GET' && operation === 'personal') {
      data = await repository.listPersonal(actor, first(request.query.enabled) === '1');
    } else if (request.method === 'GET' && operation === 'selectable') {
      data = await repository.listSelectable(actor);
    } else if (request.method === 'GET' && operation === 'detail') {
      const kind = first(request.query.kind);
      if (kind !== 'market' && kind !== 'personal') {
        throw new SkillRepositoryError(400, 'SKILL_VALIDATION_FAILED', '技能类型不合法');
      }
      data = await repository.getDetail(actor, {
        skillId: skillId(first(request.query.id)),
        kind,
      });
    } else if (request.method === 'POST' && operation === 'market/install') {
      const input = body(request);
      data = await repository.installMarket(actor, {
        skillId: skillId(input.skillId),
        expectedVersion: version(input.expectedVersion),
      });
    } else if (request.method === 'POST' && operation === 'market/toggle') {
      const input = body(request);
      data = await repository.toggleMarket(actor, {
        skillId: skillId(input.skillId),
        enabled: enabled(input.enabled),
        expectedVersion: version(input.expectedVersion),
      });
    } else if (request.method === 'POST' && operation === 'market/uninstall') {
      const input = body(request);
      await repository.uninstallMarket(actor, {
        skillId: skillId(input.skillId),
        expectedVersion: version(input.expectedVersion),
      });
      data = { deleted: true };
    } else if (request.method === 'POST' && operation === 'personal') {
      const input = body(request);
      const source = input.source === 'generated' ? 'generated' : 'upload';
      const files = input.archiveBase64 ? await filesFromArchive(input.archiveBase64) : input.files;
      data = await repository.createPersonal(actor, {
        source,
        name: input.name,
        description: input.description,
        category: input.category,
        files,
      });
    } else if (request.method === 'POST' && operation === 'personal/toggle') {
      const input = body(request);
      data = await repository.togglePersonal(actor, {
        skillId: skillId(input.skillId),
        enabled: enabled(input.enabled),
        expectedVersion: version(input.expectedVersion),
      });
    } else if (request.method === 'POST' && operation === 'personal/delete') {
      const input = body(request);
      await repository.deletePersonal(actor, {
        skillId: skillId(input.skillId),
        expectedVersion: version(input.expectedVersion),
      });
      data = { deleted: true };
    } else if (request.method === 'POST' && operation === 'market/sync') {
      if (!serviceAuthenticated) {
        throw new SkillRepositoryError(403, 'SKILL_FORBIDDEN', '只有 Harness 服务可以同步原生技能');
      }
      const input = body(request);
      if (!Array.isArray(input.skills) || input.skills.length > 40) {
        throw new SkillRepositoryError(400, 'SKILL_VALIDATION_FAILED', '同步技能列表不合法');
      }
      const skills = input.skills.map((raw) => {
        const item = raw as Record<string, unknown>;
        const originKind =
          item.originKind === 'bundled' ||
          item.originKind === 'native' ||
          item.originKind === 'snapshot'
            ? item.originKind
            : null;
        const delivery =
          item.delivery === 'platform' || item.delivery === 'native' ? item.delivery : null;
        const category =
          typeof item.category === 'string' &&
          SKILL_CATEGORIES.includes(item.category as (typeof SKILL_CATEGORIES)[number])
            ? (item.category as (typeof SKILL_CATEGORIES)[number])
            : null;
        if (
          !originKind ||
          !delivery ||
          !category ||
          typeof item.originKey !== 'string' ||
          typeof item.name !== 'string' ||
          typeof item.description !== 'string' ||
          typeof item.defaultInstalled !== 'boolean'
        ) {
          throw new SkillRepositoryError(400, 'SKILL_VALIDATION_FAILED', '同步技能元数据不合法');
        }
        return {
          originKey: item.originKey,
          originKind: originKind as 'bundled' | 'native' | 'snapshot',
          delivery: delivery as 'platform' | 'native',
          defaultInstalled: item.defaultInstalled,
          name: item.name,
          description: item.description,
          category,
          files: item.files,
        };
      });
      data = await repository.syncManagedMarketSkills(skills);
    } else if (request.method === 'POST' && operation === 'market/access') {
      const input = body(request);
      if (
        !Array.isArray(input.names) ||
        input.names.length > 64 ||
        input.names.some((name) => typeof name !== 'string')
      ) {
        throw new SkillRepositoryError(400, 'SKILL_VALIDATION_FAILED', '技能访问列表不合法');
      }
      data = await repository.filterNativeAccess(actor, input.names as string[]);
    } else if (request.method === 'POST' && operation === 'resolve') {
      const input = body(request);
      if (!Array.isArray(input.references)) {
        throw new SkillRepositoryError(400, 'SKILL_VALIDATION_FAILED', '技能引用必须是列表');
      }
      const references = input.references.map((raw) => {
        const item = raw as Record<string, unknown>;
        const kind =
          item.kind === 'market' ? 'market' : item.kind === 'personal' ? 'personal' : null;
        if (!kind) {
          throw new SkillRepositoryError(400, 'SKILL_VALIDATION_FAILED', '技能来源不合法');
        }
        return { id: skillId(item.id), kind, version: version(item.version) } as const;
      });
      data = await repository.resolve(actor, references);
    } else {
      response.setHeader(
        'Allow',
        operation === 'catalog' || operation === 'market/installed' || operation === 'personal'
          ? 'GET, POST'
          : 'POST',
      );
      response.status(404).json({
        success: false,
        error: { code: 'SKILL_ROUTE_NOT_FOUND', message: '技能接口不存在' },
        requestId,
      });
      return;
    }
    response.status(200).json({ success: true, data, requestId });
  } catch (error) {
    if (error instanceof SkillRepositoryError) {
      response.status(error.status).json({
        success: false,
        error: { code: error.code, message: error.message },
        requestId,
      });
      return;
    }
    response.status(503).json({
      success: false,
      error: { code: 'SKILL_DEPENDENCY_UNAVAILABLE', message: '技能服务暂时不可用' },
      requestId,
    });
  } finally {
    await connection?.close();
  }
}
