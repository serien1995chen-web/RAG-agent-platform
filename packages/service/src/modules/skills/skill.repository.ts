import { createHash, randomUUID } from 'node:crypto';
import type { Connection, Model } from 'mongoose';
import {
  SKILL_CATEGORIES,
  KnowledgeMarketInstallationSchema,
  KnowledgeMarketSkillSchema,
  KnowledgePersonalSkillSchema,
  type KnowledgeMarketInstallationDoc,
  type KnowledgeMarketSkillDoc,
  type KnowledgePersonalSkillDoc,
  type SkillCategory,
} from '../../shared/persistence/schemas/knowledge-skills.schemas';

export interface SkillActor {
  workspaceId: string;
  accountId: string;
}

export interface SkillFileInput {
  path: string;
  contentBase64: string;
}

export interface SkillCard {
  id: string;
  kind: 'market' | 'personal';
  source: 'market' | 'upload' | 'generated';
  name: string;
  runtimeName: string;
  description: string;
  category: SkillCategory | null;
  version: number;
  enabled: boolean;
  installed: boolean;
  sourceVersion: number;
  updatedAt: string;
}

export interface ResolvedSkill {
  id: string;
  kind: 'market' | 'personal';
  name: string;
  description: string;
  version: number;
  files: Array<{ path: string; contentBase64: string }>;
}

export interface SkillDetail {
  card: SkillCard;
  instructions: string;
}

export interface ManagedMarketSkillSyncInput {
  originKey: string;
  originKind: 'bundled' | 'native' | 'snapshot';
  delivery: 'platform' | 'native';
  defaultInstalled: boolean;
  name: string;
  description: string;
  category: SkillCategory;
  files: unknown;
}

export class SkillRepositoryError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const MARKET_SKILL_SEEDS: readonly KnowledgeMarketSkillDoc[] = [
  {
    skillId: 'skill_market_office_documents',
    slug: 'office-documents',
    name: '办公文档整理',
    description: '把会议记录、零散材料和表格整理成结构清晰、可直接交付的办公文档。',
    category: 'general-office',
    sourceVersion: 1,
    digest: '',
    status: 'active',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    files: [
      {
        path: 'SKILL.md',
        content: Buffer.from(
          [
            '---',
            'name: office-documents',
            'description: 整理会议记录、零散材料和表格并生成结构清晰的办公文档。',
            '---',
            '',
            '# 办公文档整理',
            '',
            '先确认文档目的、读者和期望格式。提取事实、决定、负责人和截止时间；缺失信息标记为待确认，不得补造。',
            '',
            '按“结论、背景、关键事项、行动项、待确认问题”组织内容。会议记录必须区分原话、决定和推断。交付前检查日期、人名、金额和行动项是否一致。',
          ].join('\n'),
        ),
      },
    ],
  },
  {
    skillId: 'skill_market_finance_reconciliation',
    slug: 'finance-reconciliation',
    name: '财务对账检查',
    description: '按共同字段核对两期台账或流水，定位差异并形成可追溯的检查说明。',
    category: 'finance',
    sourceVersion: 1,
    digest: '',
    status: 'active',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    files: [
      {
        path: 'SKILL.md',
        content: Buffer.from(
          [
            '---',
            'name: finance-reconciliation',
            'description: 核对两期台账或流水，定位金额、日期和状态差异并输出检查说明。',
            '---',
            '',
            '# 财务对账检查',
            '',
            '先确认币种、期间、金额单位和唯一匹配字段。不得默认四舍五入或自动平账。逐项列出仅出现在单侧、金额不符、状态不符和重复记录。',
            '',
            '结果包含口径、匹配规则、差异表、可能原因、待人工确认项。任何写入或财务处理建议都只能作为草稿，不代替财务审批。',
          ].join('\n'),
        ),
      },
    ],
  },
  {
    skillId: 'skill_market_contract_review',
    slug: 'contract-review',
    name: '合同要点审阅',
    description: '提炼合同主体、义务、期限、付款、责任和终止条件，并标记需要人工确认的风险。',
    category: 'legal',
    sourceVersion: 1,
    digest: '',
    status: 'active',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    files: [
      {
        path: 'SKILL.md',
        content: Buffer.from(
          [
            '---',
            'name: contract-review',
            'description: 提炼合同关键条款和缺失项，标记风险及依据，不提供最终法律意见。',
            '---',
            '',
            '# 合同要点审阅',
            '',
            '只依据提供的合同文本，先列合同版本和审阅范围。逐项提取主体、标的、金额、期限、验收、知识产权、保密、违约、解除和争议解决条款。',
            '',
            '每个风险都引用原文位置并区分事实、解释和待律师意见。不得把未出现的条款当作已约定，也不得给出最终法律结论。',
          ].join('\n'),
        ),
      },
    ],
  },
  {
    skillId: 'skill_market_management_brief',
    slug: 'management-brief',
    name: '经营情况简报',
    description: '围绕目标、实绩、偏差和决策事项，形成面向管理者的简明经营简报。',
    category: 'enterprise-management',
    sourceVersion: 1,
    digest: '',
    status: 'active',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    files: [
      {
        path: 'SKILL.md',
        content: Buffer.from(
          [
            '---',
            'name: management-brief',
            'description: 基于目标与实绩差异输出管理简报、原因假设和待决策事项。',
            '---',
            '',
            '# 经营情况简报',
            '',
            '先明确周期、业务单元、目标和数据口径。用“结论、关键指标、偏差原因、风险、待决策事项”输出，每项结论附数据依据。',
            '',
            '区分已证实原因与待验证假设，不把相关性写成因果。将需要负责人决策或跨部门协作的事项单独列出。',
          ].join('\n'),
        ),
      },
    ],
  },
  {
    skillId: 'skill_market_project_plan',
    slug: 'project-plan',
    name: '项目计划拆解',
    description: '把项目目标拆成里程碑、依赖、负责人和验收条件，并提示排期与资源风险。',
    category: 'project-management',
    sourceVersion: 1,
    digest: '',
    status: 'active',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    files: [
      {
        path: 'SKILL.md',
        content: Buffer.from(
          [
            '---',
            'name: project-plan',
            'description: 将项目目标拆成可交付里程碑、任务、依赖、负责人和验收标准。',
            '---',
            '',
            '# 项目计划拆解',
            '',
            '确认项目目标、交付日期、范围限制和可用资源。按可验收成果拆分里程碑，再列任务、前置依赖、负责人和完成证据。',
            '',
            '遇到缺少估算依据时明确列出假设和待确认项，不生成看似精确的虚假工期。单独标识关键路径、外部依赖、资源冲突和范围蔓延风险。',
          ].join('\n'),
        ),
      },
    ],
  },
  {
    skillId: 'skill_market_data_analysis',
    slug: 'data-analysis',
    name: '数据分析结论',
    description: '从表格中检查口径与异常，围绕业务问题给出证据、图表建议和结论。',
    category: 'data-analysis',
    sourceVersion: 1,
    digest: '',
    status: 'active',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    files: [
      {
        path: 'SKILL.md',
        content: Buffer.from(
          [
            '---',
            'name: data-analysis',
            'description: 检查数据口径和异常，围绕业务问题输出有证据的数据结论。',
            '---',
            '',
            '# 数据分析结论',
            '',
            '先读取列定义、样本范围、时间范围和缺失值，再回答业务问题。计算过程保留字段来源和筛选条件；不得根据截图或摘要猜测未提供的数据。',
            '',
            '结论按“回答、证据、比较、异常、限制、下一步”组织。区分统计相关与业务因果，建议交叉验证异常值和统计口径变化。',
          ].join('\n'),
        ),
      },
    ],
  },
  {
    skillId: 'skill_market_recruiting_interview',
    slug: 'recruiting-interview',
    name: '结构化面试提纲',
    description: '依据岗位要求和候选人材料设计结构化问题、追问与评分证据。',
    category: 'human-resources',
    sourceVersion: 1,
    digest: '',
    status: 'active',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    files: [
      {
        path: 'SKILL.md',
        content: Buffer.from(
          [
            '---',
            'name: recruiting-interview',
            'description: 根据岗位要求设计结构化面试问题、追问和基于证据的评分标准。',
            '---',
            '',
            '# 结构化面试提纲',
            '',
            '从岗位职责中提取能力项，避免把年龄、婚育、健康等无关个人信息作为判断依据。每项能力设计行为问题、追问和证据评分锚点。',
            '',
            '候选人材料只作为追问线索，不得把推断当作事实。面试结束后分别记录“观察到的证据、尚缺证据、建议”，不输出缺乏依据的人格判断。',
          ].join('\n'),
        ),
      },
    ],
  },
];

const RESERVED_MANAGED_SKILL_NAMES = new Set([
  'dsh-doc',
  'office',
  'vercel-react-best-practices',
  'web-design-guidelines',
]);

function digestFiles(files: readonly { path: string; content: Buffer }[]): string {
  const hash = createHash('sha256');
  for (const file of [...files].sort((left, right) => left.path.localeCompare(right.path))) {
    hash.update(file.path);
    hash.update('\0');
    hash.update(file.content);
    hash.update('\0');
  }
  return hash.digest('hex');
}

function cleanText(value: unknown, field: string, maximum: number): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length === 0 || text.length > maximum) {
    throw new SkillRepositoryError(400, 'SKILL_VALIDATION_FAILED', `${field} 长度不合法`);
  }
  return text;
}

function decodeFiles(input: unknown): Array<{ path: string; content: Buffer }> {
  if (!Array.isArray(input) || input.length === 0) {
    throw new SkillRepositoryError(400, 'SKILL_VALIDATION_FAILED', '技能包不能为空');
  }
  if (input.length > 100) {
    throw new SkillRepositoryError(400, 'SKILL_VALIDATION_FAILED', '技能包文件数量超过限制');
  }
  let total = 0;
  const seen = new Set<string>();
  const files = input.map((raw) => {
    const item = raw as Partial<SkillFileInput>;
    const path = cleanText(item.path, 'path', 240)
      .replaceAll('\\', '/')
      .replace(/^\.\/+/u, '');
    if (
      path.startsWith('/') ||
      path.split('/').some((part) => part === '' || part === '.' || part === '..') ||
      seen.has(path)
    ) {
      throw new SkillRepositoryError(400, 'SKILL_VALIDATION_FAILED', '技能包包含非法或重复路径');
    }
    seen.add(path);
    if (
      typeof item.contentBase64 !== 'string' ||
      !/^[A-Za-z0-9+/]*={0,2}$/u.test(item.contentBase64)
    ) {
      throw new SkillRepositoryError(400, 'SKILL_VALIDATION_FAILED', `文件 ${path} 内容不合法`);
    }
    const content = Buffer.from(item.contentBase64, 'base64');
    if (content.byteLength > 1_048_576) {
      throw new SkillRepositoryError(400, 'SKILL_VALIDATION_FAILED', `文件 ${path} 超过大小限制`);
    }
    total += content.byteLength;
    if (total > 5_242_880) {
      throw new SkillRepositoryError(400, 'SKILL_VALIDATION_FAILED', '技能包总大小超过限制');
    }
    return { path, content };
  });
  const normalizedFiles =
    files.length === 1 &&
    files[0]!.path.toLowerCase().endsWith('.md') &&
    files[0]!.path.toLowerCase() !== 'skill.md'
      ? [{ ...files[0]!, path: 'SKILL.md' }]
      : files;
  const definition = normalizedFiles.find((file) => file.path.toLowerCase() === 'skill.md');
  if (!definition) {
    throw new SkillRepositoryError(400, 'SKILL_VALIDATION_FAILED', '技能包缺少根目录 SKILL.md');
  }
  if (normalizedFiles.filter((file) => file.path.toLowerCase().endsWith('/skill.md')).length > 0) {
    throw new SkillRepositoryError(400, 'SKILL_VALIDATION_FAILED', '一次只能上传一个根技能');
  }
  return normalizedFiles;
}

function parsedDefinition(content: Buffer): { name: string; description: string } {
  const text = content.toString('utf8');
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(text)?.[1] ?? '';
  const name = /^name:\s*(.+)$/mu.exec(frontmatter)?.[1]?.trim() ?? '';
  const description = /^description:\s*(.+)$/mu.exec(frontmatter)?.[1]?.trim() ?? '';
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name)) {
    throw new SkillRepositoryError(400, 'SKILL_VALIDATION_FAILED', 'SKILL.md 缺少合法的 name');
  }
  if (description.length < 3 || description.length > 2000) {
    throw new SkillRepositoryError(
      400,
      'SKILL_VALIDATION_FAILED',
      'SKILL.md 缺少合法的 description',
    );
  }
  return { name, description };
}

function publicSkillInstructions(
  files: readonly { path: string; content: Buffer | { buffer: Uint8Array } }[],
): string {
  const definition = files.find((file) => file.path.toLowerCase() === 'skill.md');
  if (!definition) return '';
  const content = Buffer.isBuffer(definition.content)
    ? definition.content
    : Buffer.from(definition.content.buffer);
  return content
    .toString('utf8')
    .replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u, '')
    .trim()
    .slice(0, 16_000);
}

export function validateSkillPackage(input: unknown): {
  files: Array<{ path: string; content: Buffer }>;
  slug: string;
  description: string;
  digest: string;
} {
  const files = decodeFiles(input);
  const definition = parsedDefinition(
    files.find((file) => file.path.toLowerCase() === 'skill.md')!.content,
  );
  return {
    files,
    slug: definition.name,
    description: definition.description,
    digest: digestFiles(files),
  };
}

export class KnowledgeSkillRepository {
  private readonly market: Model<KnowledgeMarketSkillDoc>;
  private readonly personal: Model<KnowledgePersonalSkillDoc>;
  private readonly installations: Model<KnowledgeMarketInstallationDoc>;

  constructor(private readonly connection: Connection) {
    this.market = connection.model<KnowledgeMarketSkillDoc>(
      'KnowledgeMarketSkill',
      KnowledgeMarketSkillSchema,
    );
    this.personal = connection.model<KnowledgePersonalSkillDoc>(
      'KnowledgePersonalSkill',
      KnowledgePersonalSkillSchema,
    );
    this.installations = connection.model<KnowledgeMarketInstallationDoc>(
      'KnowledgeMarketInstallation',
      KnowledgeMarketInstallationSchema,
    );
  }

  async assertActiveMember(actor: SkillActor): Promise<void> {
    const member = await this.connection.collection('knowledge_team_members').findOne({
      workspaceId: actor.workspaceId,
      accountId: actor.accountId,
      status: 'active',
    });
    if (!member) {
      throw new SkillRepositoryError(403, 'SKILL_FORBIDDEN', '当前账号不是该团队的活跃成员');
    }
  }

  async ensureMarketCatalog(): Promise<void> {
    await this.market.bulkWrite(
      MARKET_SKILL_SEEDS.map((seed) => {
        const { createdAt: _createdAt, updatedAt: _updatedAt, ...insert } = seed;
        return {
          updateOne: {
            filter: { skillId: seed.skillId },
            update: {
              $setOnInsert: {
                ...insert,
                digest: digestFiles(seed.files),
              },
            },
            upsert: true,
          },
        };
      }),
      { ordered: false },
    );
  }

  async listCatalog(
    actor: SkillActor,
    filter: { category?: string | undefined; query?: string | undefined },
  ): Promise<SkillCard[]> {
    await this.ensureMarketCatalog();
    await this.assertActiveMember(actor);
    await this.ensureDefaultMarketInstallations(actor);
    const query = filter.query?.trim().toLocaleLowerCase();
    const queryFilter = query
      ? {
          $or: [
            { name: { $regex: query.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), $options: 'i' } },
            {
              description: { $regex: query.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), $options: 'i' },
            },
          ],
        }
      : {};
    const marketFilter = query
      ? { status: 'active' as const, ...queryFilter }
      : {
          status: 'active' as const,
          ...(filter.category ? { category: filter.category as SkillCategory } : {}),
        };
    const [market, installations] = await Promise.all([
      this.market.find(marketFilter).sort({ category: 1, name: 1 }).lean().exec(),
      this.installations
        .find({
          workspaceId: actor.workspaceId,
          ownerAccountId: actor.accountId,
        })
        .lean()
        .exec(),
    ]);
    const bySkill = new Map(installations.map((item) => [item.skillId, item]));
    return market.map((item) => {
      const installation = bySkill.get(item.skillId);
      return {
        id: item.skillId,
        kind: 'market',
        source: 'market',
        name: item.name,
        runtimeName: item.slug,
        description: item.description,
        category: item.category,
        version: installation?.version ?? 0,
        sourceVersion: item.sourceVersion,
        enabled: installation?.enabled ?? false,
        installed: installation?.installed ?? false,
        updatedAt: item.updatedAt.toISOString(),
      };
    });
  }

  private async ensureDefaultMarketInstallations(actor: SkillActor): Promise<void> {
    const defaults = await this.market
      .find({ status: 'active', defaultInstalled: true })
      .select({ skillId: 1, sourceVersion: 1 })
      .lean()
      .exec();
    if (defaults.length === 0) return;
    const existing = await this.installations
      .find({
        workspaceId: actor.workspaceId,
        ownerAccountId: actor.accountId,
        skillId: { $in: defaults.map((item) => item.skillId) },
      })
      .select({ skillId: 1 })
      .lean()
      .exec();
    const known = new Set(existing.map((item) => item.skillId));
    for (const skill of defaults) {
      if (known.has(skill.skillId)) continue;
      try {
        await this.installations.create({
          workspaceId: actor.workspaceId,
          ownerAccountId: actor.accountId,
          skillId: skill.skillId,
          installed: true,
          enabled: true,
          installedVersion: skill.sourceVersion,
          version: 1,
        });
      } catch (error) {
        if ((error as { code?: number }).code !== 11000) throw error;
      }
    }
  }

  async syncManagedMarketSkills(
    inputs: readonly ManagedMarketSkillSyncInput[],
  ): Promise<SkillCard[]> {
    const synced: Array<{ skillId: string; sourceVersion: number }> = [];
    for (const input of inputs) {
      const validated = validateSkillPackage(input.files);
      if (validated.slug !== input.name) {
        throw new SkillRepositoryError(
          400,
          'SKILL_VALIDATION_FAILED',
          `同步技能 ${input.originKey} 的运行名称与 SKILL.md 不一致`,
        );
      }
      const originKey = input.originKey.trim();
      if (!/^[a-z0-9][a-z0-9._:-]{2,180}$/u.test(originKey)) {
        throw new SkillRepositoryError(400, 'SKILL_VALIDATION_FAILED', '技能来源标识不合法');
      }
      const skillId = `skill_market_native_${createHash('sha256')
        .update(originKey)
        .digest('hex')
        .slice(0, 20)}`;
      const existing = await this.market
        .findOne({ skillId, originKey })
        .select({ sourceVersion: 1, digest: 1 })
        .lean()
        .exec();
      if (existing?.digest === validated.digest) {
        await this.market.updateOne(
          { skillId, originKey },
          {
            $set: {
              name: cleanText(input.name, 'name', 120),
              description: cleanText(input.description, 'description', 4000),
              category: input.category,
              originKind: input.originKind,
              delivery: input.delivery,
              defaultInstalled: input.defaultInstalled,
              status: 'active',
            },
          },
        );
        synced.push({ skillId, sourceVersion: existing.sourceVersion });
        continue;
      }
      const sourceVersion = existing === null ? 1 : existing.sourceVersion + 1;
      await this.market.updateOne(
        { skillId, originKey },
        {
          $set: {
            skillId,
            slug: validated.slug,
            name: cleanText(input.name, 'name', 120),
            description: cleanText(input.description, 'description', 4000),
            category: input.category,
            sourceVersion,
            digest: validated.digest,
            files: validated.files,
            originKey,
            originKind: input.originKind,
            delivery: input.delivery,
            defaultInstalled: input.defaultInstalled,
            status: 'active',
          },
        },
        { upsert: true },
      );
      synced.push({ skillId, sourceVersion });
    }
    return synced.map((item) => ({
      id: item.skillId,
      kind: 'market',
      source: 'market',
      name: item.skillId,
      runtimeName: item.skillId,
      description: '',
      category: null,
      version: item.sourceVersion,
      sourceVersion: item.sourceVersion,
      enabled: true,
      installed: false,
      updatedAt: new Date().toISOString(),
    }));
  }

  async filterNativeAccess(
    actor: SkillActor,
    names: readonly string[],
  ): Promise<{ allowed: string[]; denied: string[] }> {
    await this.assertActiveMember(actor);
    const normalized = [
      ...new Set(names.filter((name) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name))),
    ];
    const managed = await this.market
      .find({ slug: { $in: normalized }, defaultInstalled: true, status: 'active' })
      .select({ slug: 1, skillId: 1 })
      .lean()
      .exec();
    await this.ensureDefaultMarketInstallations(actor);
    const managedBySlug = new Map(managed.map((item) => [item.slug, item.skillId]));
    const relations = await this.installations
      .find({
        workspaceId: actor.workspaceId,
        ownerAccountId: actor.accountId,
        skillId: { $in: [...managedBySlug.values()] },
      })
      .select({ skillId: 1, installed: 1, enabled: 1 })
      .lean()
      .exec();
    const enabled = new Set(
      relations.filter((item) => item.installed && item.enabled).map((item) => item.skillId),
    );
    const allowed: string[] = [];
    const denied: string[] = [];
    for (const name of normalized) {
      const skillId = managedBySlug.get(name);
      if (skillId === undefined || enabled.has(skillId)) allowed.push(name);
      else denied.push(name);
    }
    return { allowed, denied };
  }

  async listInstalled(actor: SkillActor): Promise<SkillCard[]> {
    const catalog = await this.listCatalog(actor, {});
    return catalog.filter((item) => item.installed);
  }

  async listSelectable(actor: SkillActor): Promise<SkillCard[]> {
    const [market, personal] = await Promise.all([
      this.listInstalled(actor),
      this.listPersonal(actor, true),
    ]);
    return [...market.filter((item) => item.enabled), ...personal].sort((left, right) =>
      left.name.localeCompare(right.name),
    );
  }

  async getDetail(
    actor: SkillActor,
    reference: { skillId: string; kind: 'market' | 'personal' },
  ): Promise<SkillDetail> {
    if (reference.kind === 'market') {
      const card = (await this.listCatalog(actor, {})).find(
        (item) => item.id === reference.skillId,
      );
      if (!card) throw new SkillRepositoryError(404, 'SKILL_NOT_FOUND', '市场技能不存在');
      const record = await this.market
        .findOne({ skillId: reference.skillId, status: 'active' })
        .lean()
        .exec();
      if (!record) throw new SkillRepositoryError(404, 'SKILL_NOT_FOUND', '市场技能不存在');
      return { card, instructions: publicSkillInstructions(record.files) };
    }
    const card = (await this.listPersonal(actor)).find((item) => item.id === reference.skillId);
    if (!card) throw new SkillRepositoryError(404, 'SKILL_NOT_FOUND', '个人技能不存在');
    const record = await this.personal
      .findOne({
        skillId: reference.skillId,
        workspaceId: actor.workspaceId,
        ownerAccountId: actor.accountId,
        status: 'active',
      })
      .lean()
      .exec();
    if (!record) throw new SkillRepositoryError(404, 'SKILL_NOT_FOUND', '个人技能不存在');
    return { card, instructions: publicSkillInstructions(record.files) };
  }

  async installMarket(
    actor: SkillActor,
    input: { skillId: string; expectedVersion: number },
  ): Promise<SkillCard> {
    return this.toggleMarket(actor, {
      skillId: input.skillId,
      enabled: true,
      expectedVersion: input.expectedVersion,
    });
  }

  async listPersonal(actor: SkillActor, enabledOnly = false): Promise<SkillCard[]> {
    await this.assertActiveMember(actor);
    const records = await this.personal
      .find({
        workspaceId: actor.workspaceId,
        ownerAccountId: actor.accountId,
        status: 'active',
        ...(enabledOnly ? { enabled: true } : {}),
      })
      .sort({ updatedAt: -1 })
      .lean()
      .exec();
    return records.map((item) => ({
      id: item.skillId,
      kind: 'personal',
      source: item.source,
      name: item.name,
      runtimeName: item.slug,
      description: item.description,
      category: item.category,
      version: item.version,
      sourceVersion: item.sourceVersion,
      enabled: item.enabled,
      installed: false,
      updatedAt: item.updatedAt.toISOString(),
    }));
  }

  async toggleMarket(
    actor: SkillActor,
    input: { skillId: string; enabled: boolean; expectedVersion: number },
  ): Promise<SkillCard> {
    await this.ensureMarketCatalog();
    await this.assertActiveMember(actor);
    const skill = await this.market
      .findOne({ skillId: input.skillId, status: 'active' })
      .lean()
      .exec();
    if (!skill) throw new SkillRepositoryError(404, 'SKILL_NOT_FOUND', '市场技能不存在');
    const owner = {
      workspaceId: actor.workspaceId,
      ownerAccountId: actor.accountId,
      skillId: input.skillId,
    };
    let installation = await this.installations.findOne(owner).lean().exec();
    if (!installation) {
      if (input.expectedVersion !== 0) {
        throw new SkillRepositoryError(409, 'SKILL_VERSION_CONFLICT', '技能状态已在其他窗口变化');
      }
      try {
        installation = await this.installations.create({
          ...owner,
          installed: true,
          enabled: input.enabled,
          installedVersion: skill.sourceVersion,
          version: 1,
        });
      } catch (error) {
        if ((error as { code?: number }).code !== 11000) throw error;
        throw new SkillRepositoryError(409, 'SKILL_VERSION_CONFLICT', '技能状态已在其他窗口变化');
      }
    } else {
      if (installation.version !== input.expectedVersion) {
        throw new SkillRepositoryError(409, 'SKILL_VERSION_CONFLICT', '技能状态已在其他窗口变化');
      }
      const updated = await this.installations
        .findOneAndUpdate(
          { ...owner, version: input.expectedVersion, installed: installation.installed },
          {
            $set: {
              installed: true,
              enabled: input.enabled,
              installedVersion: skill.sourceVersion,
            },
            $inc: { version: 1 },
          },
          { new: true },
        )
        .lean()
        .exec();
      if (!updated) {
        throw new SkillRepositoryError(409, 'SKILL_VERSION_CONFLICT', '技能状态已在其他窗口变化');
      }
      installation = updated;
    }
    return {
      id: skill.skillId,
      kind: 'market',
      source: 'market',
      name: skill.name,
      runtimeName: skill.slug,
      description: skill.description,
      category: skill.category,
      version: installation.version,
      sourceVersion: skill.sourceVersion,
      enabled: installation.enabled,
      installed: installation.installed,
      updatedAt: new Date().toISOString(),
    };
  }

  async uninstallMarket(
    actor: SkillActor,
    input: { skillId: string; expectedVersion: number },
  ): Promise<void> {
    await this.assertActiveMember(actor);
    const owner = {
      workspaceId: actor.workspaceId,
      ownerAccountId: actor.accountId,
      skillId: input.skillId,
    };
    const current = await this.installations.findOne(owner).lean().exec();
    if (!current) throw new SkillRepositoryError(404, 'SKILL_NOT_FOUND', '技能尚未安装');
    if (current.version !== input.expectedVersion) {
      throw new SkillRepositoryError(409, 'SKILL_VERSION_CONFLICT', '技能状态已在其他窗口变化');
    }
    if (current.enabled) {
      throw new SkillRepositoryError(409, 'SKILL_ENABLED', '请先关闭技能再删除');
    }
    const result = await this.installations
      .findOneAndUpdate(
        { ...owner, version: input.expectedVersion, enabled: false },
        { $set: { installed: false, enabled: false }, $inc: { version: 1 } },
        { new: true },
      )
      .exec();
    if (!result)
      throw new SkillRepositoryError(409, 'SKILL_VERSION_CONFLICT', '技能状态已在其他窗口变化');
  }

  async createPersonal(
    actor: SkillActor,
    input: {
      source: 'upload' | 'generated';
      name?: unknown;
      description?: unknown;
      category?: unknown;
      files: unknown;
    },
  ): Promise<SkillCard> {
    await this.assertActiveMember(actor);
    const validated = validateSkillPackage(input.files);
    if (RESERVED_MANAGED_SKILL_NAMES.has(validated.slug)) {
      throw new SkillRepositoryError(
        409,
        'SKILL_NAME_RESERVED',
        `技能名称 ${validated.slug} 由 Harness 内置市场技能保留`,
      );
    }
    const suppliedName = typeof input.name === 'string' ? input.name.trim() : '';
    const displayName =
      suppliedName.length > 0 ? cleanText(suppliedName, 'name', 120) : validated.slug;
    const description =
      typeof input.description === 'string' && input.description.trim().length > 0
        ? cleanText(input.description, 'description', 4000)
        : validated.description;
    if (
      input.category !== undefined &&
      input.category !== null &&
      (typeof input.category !== 'string' ||
        !SKILL_CATEGORIES.includes(input.category as SkillCategory))
    ) {
      throw new SkillRepositoryError(400, 'SKILL_VALIDATION_FAILED', '技能分类不合法');
    }
    const category = typeof input.category === 'string' ? (input.category as SkillCategory) : null;
    const skillId = `skill_${randomUUID()}`;
    const record = await this.personal.create({
      skillId,
      workspaceId: actor.workspaceId,
      ownerAccountId: actor.accountId,
      source: input.source,
      slug: validated.slug,
      name: displayName,
      runtimeName: validated.slug,
      description,
      category,
      sourceVersion: 1,
      digest: validated.digest,
      files: validated.files,
      enabled: true,
      status: 'active',
      version: 1,
      deletedAt: null,
    });
    return {
      id: record.skillId,
      kind: 'personal',
      source: record.source,
      name: record.name,
      runtimeName: record.slug,
      description: record.description,
      category: record.category,
      version: record.version,
      sourceVersion: record.sourceVersion,
      enabled: true,
      installed: false,
      updatedAt: record.updatedAt.toISOString(),
    };
  }

  async togglePersonal(
    actor: SkillActor,
    input: { skillId: string; enabled: boolean; expectedVersion: number },
  ): Promise<SkillCard> {
    await this.assertActiveMember(actor);
    const owner = {
      skillId: input.skillId,
      workspaceId: actor.workspaceId,
      ownerAccountId: actor.accountId,
      status: 'active' as const,
    };
    const record = await this.personal
      .findOneAndUpdate(
        { ...owner, version: input.expectedVersion },
        { $set: { enabled: input.enabled }, $inc: { version: 1 } },
        { new: true },
      )
      .lean()
      .exec();
    if (!record) {
      const current = await this.personal.findOne(owner).lean().exec();
      if (!current) throw new SkillRepositoryError(404, 'SKILL_NOT_FOUND', '个人技能不存在');
      throw new SkillRepositoryError(409, 'SKILL_VERSION_CONFLICT', '技能状态已在其他窗口变化');
    }
    return {
      id: record.skillId,
      kind: 'personal',
      source: record.source,
      name: record.name,
      runtimeName: record.slug,
      description: record.description,
      category: record.category,
      version: record.version,
      sourceVersion: record.sourceVersion,
      enabled: record.enabled,
      installed: false,
      updatedAt: record.updatedAt.toISOString(),
    };
  }

  async deletePersonal(
    actor: SkillActor,
    input: { skillId: string; expectedVersion: number },
  ): Promise<void> {
    await this.assertActiveMember(actor);
    const owner = {
      skillId: input.skillId,
      workspaceId: actor.workspaceId,
      ownerAccountId: actor.accountId,
      status: 'active' as const,
    };
    const current = await this.personal.findOne(owner).lean().exec();
    if (!current) throw new SkillRepositoryError(404, 'SKILL_NOT_FOUND', '个人技能不存在');
    if (current.version !== input.expectedVersion) {
      throw new SkillRepositoryError(409, 'SKILL_VERSION_CONFLICT', '技能状态已在其他窗口变化');
    }
    if (current.enabled) {
      throw new SkillRepositoryError(409, 'SKILL_ENABLED', '请先关闭技能再删除');
    }
    const result = await this.personal
      .findOneAndUpdate(
        { ...owner, version: input.expectedVersion, enabled: false },
        {
          $set: { status: 'deleted', deletedAt: new Date(), files: [], description: '' },
          $inc: { version: 1 },
        },
        { new: true },
      )
      .exec();
    if (!result)
      throw new SkillRepositoryError(409, 'SKILL_VERSION_CONFLICT', '技能状态已在其他窗口变化');
  }

  async resolve(
    actor: SkillActor,
    references: readonly { id: string; kind: 'market' | 'personal'; version: number }[],
  ): Promise<{ items: ResolvedSkill[]; revoked: string[] }> {
    await this.assertActiveMember(actor);
    if (references.length > 12) {
      throw new SkillRepositoryError(400, 'SKILL_VALIDATION_FAILED', '一次选择的技能过多');
    }
    const items: ResolvedSkill[] = [];
    const revoked: string[] = [];
    for (const reference of references) {
      if (reference.kind === 'personal') {
        const record = await this.personal
          .findOne({
            skillId: reference.id,
            workspaceId: actor.workspaceId,
            ownerAccountId: actor.accountId,
            status: 'active',
            enabled: true,
          })
          .lean()
          .exec();
        if (!record || record.sourceVersion < reference.version) {
          revoked.push(reference.id);
          continue;
        }
        items.push({
          id: record.skillId,
          kind: 'personal',
          name: record.name,
          description: record.description,
          version: reference.version,
          files: record.files.map((file) => ({
            path: file.path,
            contentBase64: file.content.toString('base64'),
          })),
        });
        continue;
      }
      const [record, installation] = await Promise.all([
        this.market.findOne({ skillId: reference.id, status: 'active' }).lean().exec(),
        this.installations
          .findOne({
            skillId: reference.id,
            workspaceId: actor.workspaceId,
            ownerAccountId: actor.accountId,
            installed: true,
            enabled: true,
          })
          .lean()
          .exec(),
      ]);
      if (!record || !installation || record.sourceVersion !== reference.version) {
        revoked.push(reference.id);
        continue;
      }
      items.push({
        id: record.skillId,
        kind: 'market',
        name: record.name,
        description: record.description,
        version: reference.version,
        files: record.files.map((file) => ({
          path: file.path,
          contentBase64: file.content.toString('base64'),
        })),
      });
    }
    return { items, revoked };
  }
}
