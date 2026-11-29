import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium, expect as playwrightExpect, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerKnowledgeModels } from '../../packages/service/src/shared/persistence/schemas/knowledge-index';
import { createKnowledgeMongoConnection } from '../../packages/service/src/shared/runtime/knowledge-connections';
import { startB06aApp, type B06aAppHarness } from './b06a-harness';
import { apiHeaders, consoleCookie } from './s4-app-harness';

const root = resolve(import.meta.dirname, '../..');
const suffix = randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase();
const workspaceId = `ws_kb_six_audit_${suffix}`;
const memberId = `mem_kb_six_audit_${suffix}`;
const authToken = `kb-six-audit-${suffix}`;
const fixturePath = join(root, 'test/fixtures/kb-import-heading-scroll-matrix.md');
const evidenceDir = join(root, 'test-results', 'kb-six-interaction-audit-20261127');
const importedName = `六项验收-${suffix}.md`;
const failedName = `受控训练异常-${suffix}.md`;
const advancedName = `受控复合索引任务-${suffix}.md`;
const urlFixture = 'https://doc.fastgpt.cn/';

interface SourceView {
  id: string;
  name: string;
  kind: string;
  version: number;
  sourceVersion: number;
  processingStatus: string;
  effectivePermission?: string;
  [key: string]: unknown;
}

interface PageView<T> {
  items: T[];
}

interface Mismatch {
  id: string;
  area: string;
  severity: 'P0' | 'P1' | 'P2';
  expected: unknown;
  actual: unknown;
  evidence: string;
}

let app: B06aAppHarness;
let browser: Browser;
let cookie: Awaited<ReturnType<typeof consoleCookie>>;
let connection: Awaited<ReturnType<typeof createKnowledgeMongoConnection>>;
let models: ReturnType<typeof registerKnowledgeModels>;
let spaceId = '';
let importedSourceId = '';
let failedSourceId = '';
let advancedSourceId = '';

function sleep(ms: number) {
  return new Promise((resolveWait) => setTimeout(resolveWait, ms));
}

async function api<T = Record<string, unknown>>(
  path: string,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  body?: unknown,
): Promise<T> {
  const response = await fetch(`${app.baseUrl}${path}`, {
    method,
    headers: {
      ...apiHeaders({
        authToken,
        workspaceId,
        idempotencyKey: method === 'GET' ? undefined : `kb-six-${suffix}-${randomUUID()}`,
      }),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const payload = (await response.json().catch(() => ({}))) as {
    success?: boolean;
    data?: T;
    error?: unknown;
  };
  if (!response.ok || payload.success !== true) {
    throw new Error(`${method} ${path} failed: ${response.status} ${JSON.stringify(payload)}`);
  }
  return payload.data as T;
}

async function writeJson(name: string, value: unknown) {
  await mkdir(evidenceDir, { recursive: true });
  await writeFile(join(evidenceDir, `${name}.json`), `${JSON.stringify(value, null, 2)}\n`);
}

async function capture(page: Page, name: string) {
  await mkdir(evidenceDir, { recursive: true });
  await page.screenshot({ path: join(evidenceDir, `${name}.png`), fullPage: true });
  const metrics = await page.evaluate(() => {
    const rect = (selector: string) => {
      const element = document.querySelector<HTMLElement>(selector);
      if (!element) return null;
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return {
        x: Math.round(box.x),
        y: Math.round(box.y),
        width: Math.round(box.width),
        height: Math.round(box.height),
        padding: style.padding,
        margin: style.margin,
        gap: style.gap,
        borderRadius: style.borderRadius,
        maxWidth: style.maxWidth,
        overflowY: style.overflowY,
      };
    };
    return {
      url: location.href,
      viewport: { width: innerWidth, height: innerHeight },
      document: {
        width: document.documentElement.scrollWidth,
        height: document.documentElement.scrollHeight,
        clientWidth: document.documentElement.clientWidth,
        clientHeight: document.documentElement.clientHeight,
      },
      layout: {
        importPage: rect('.kb2-import-page'),
        importBody: rect('.kb2-import-body'),
        importMain: rect('.kb2-import-main'),
        preview: rect('.kb2-local-file-preview'),
        retrainHeader: rect('.kb2-import-preview__header'),
        modal: rect('.kb2-modal'),
        tagActions: rect('.kb2-tag-assignment-actions'),
        infoPanel: rect('.kb2-info-panel'),
      },
      bodyText: document.body.innerText.replace(/\s+/g, ' ').slice(0, 16_000),
    };
  });
  await writeFile(
    join(evidenceDir, `${name}.metrics.json`),
    `${JSON.stringify(metrics, null, 2)}\n`,
  );
  return metrics;
}

function observeNetwork(page: Page) {
  const entries: Array<Record<string, unknown>> = [];
  page.on('request', (request) => {
    if (!request.url().includes('/v1/knowledge/')) return;
    entries.push({
      method: request.method(),
      path: new URL(request.url()).pathname,
      body: request.postData() ?? null,
    });
  });
  return entries;
}

async function setModelBindings() {
  await api(`/v1/knowledge/spaces/${spaceId}/model-bindings`, 'PUT', {
    version: 1,
    bindings: [
      {
        modelType: 'llm',
        modelId: 'mock-llm-general',
        displayName: 'Mock general LLM',
        requiredCapabilities: ['chat'],
        status: 'active',
      },
      {
        modelType: 'embedding',
        modelId: 'mock-embedding-768',
        displayName: 'Mock embedding 768',
        requiredCapabilities: ['dimension:768', 'text-embedding'],
        status: 'active',
      },
    ],
  });
}

async function seedFailureFixtures() {
  const failed = await api<SourceView>(`/v1/knowledge/spaces/${spaceId}/sources`, 'POST', {
    kind: 'file',
    name: failedName,
    directoryId: null,
    searchEnabled: true,
    metadata: { controlledFailure: true },
  });
  failedSourceId = failed.id;
  await models.KnowledgeSource.updateOne(
    { workspaceId, _id: failedSourceId },
    { $set: { processingStatus: 'failed' }, $inc: { version: 1, sourceVersion: 1 } },
  );
  await models.KnowledgeJob.create({
    workspaceId,
    knowledgeSpaceId: spaceId,
    version: 1,
    deletedAt: null,
    createdByMemberId: memberId,
    updatedByMemberId: memberId,
    kind: 'parse',
    resourceType: 'source',
    resourceId: failedSourceId,
    status: 'failed',
    priority: 0,
    idempotencyKey: `controlled-failure-${suffix}`,
    inputSnapshot: { sourceId: failedSourceId, sourceVersion: 1 },
    progress: { stage: 'parse', completed: 0, total: 1, percent: 0 },
    attempts: 1,
    maxAttempts: 3,
    attemptEpoch: 1,
    fencingToken: `controlled-${suffix}`,
    error: { code: 'KNOWLEDGE_UNSUPPORTED_CONTENT', messageKey: 'test.unsupported_content' },
    result: null,
    expiresAt: new Date(Date.now() + 86_400_000),
  });

  const advanced = await api<SourceView>(`/v1/knowledge/spaces/${spaceId}/sources`, 'POST', {
    kind: 'file',
    name: advancedName,
    directoryId: null,
    searchEnabled: true,
    metadata: {
      chunkingConfigSnapshot: {
        trainingType: 'chunk',
        imageIndex: true,
        autoIndexes: true,
      },
    },
  });
  advancedSourceId = advanced.id;
  await models.KnowledgeSource.updateOne(
    { workspaceId, _id: advancedSourceId },
    { $set: { processingStatus: 'queued' }, $inc: { version: 1 } },
  );
}

async function latestImportedSource(timeoutMs = 60_000): Promise<SourceView> {
  const deadline = Date.now() + timeoutMs;
  let latest: SourceView | undefined;
  while (Date.now() < deadline) {
    const page = await api<PageView<SourceView>>(
      `/v1/knowledge/spaces/${spaceId}/sources?limit=200&sort=-updatedAt`,
      'GET',
    );
    latest = page.items.find((source) => source.kind === 'file' && source.name === importedName);
    if (latest?.processingStatus === 'ready') return latest;
    await sleep(500);
  }
  if (latest) return latest;
  throw new Error(`source ${importedName} was not created`);
}

async function importFixtureThroughUi(page: Page) {
  await page.goto(
    `${app.baseUrl}/dataset/detail?datasetId=${spaceId}&currentTab=import&source=fileLocal`,
    { waitUntil: 'networkidle' },
  );
  await page.locator('input[type="file"]').setInputFiles({
    name: importedName,
    mimeType: 'text/markdown',
    buffer: await readFile(fixturePath),
  });
  await playwrightExpect(page.getByText('上传完成', { exact: true })).toBeVisible({
    timeout: 60_000,
  });
  await page.getByRole('button', { name: '下一步' }).click();
  await playwrightExpect(page.getByText('数据处理方式设置', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '下一步' }).click();
  await playwrightExpect(page.getByText('文件列表', { exact: true })).toBeVisible();
  await page.locator('.kb2-local-file-row').first().click();
  await playwrightExpect(page.locator('.kb2-chunk-preview').first()).toBeVisible({
    timeout: 60_000,
  });
  await page.getByRole('button', { name: '下一步' }).click();
  await page.getByRole('button', { name: /开始上传/ }).click();
  await page.waitForURL((url) => url.searchParams.get('currentTab') === 'collectionCard', {
    timeout: 60_000,
  });
  const source = await latestImportedSource();
  importedSourceId = source.id;
  return source;
}

beforeAll(async () => {
  process.env.KB_TEST_MONGO_URI ??=
    'mongodb://127.0.0.1:27017/kb_six_interaction_audit_20261127?replicaSet=rs0';
  process.env.KB_TEST_REDIS_URL ??= 'redis://127.0.0.1:6379/14';
  process.env.KB_TEST_PG_URL ??= 'postgresql://kb:kb_dev_password@127.0.0.1:5432/kb';
  process.env.KB_TEST_S3_ENDPOINT ??= 'http://127.0.0.1:9000';
  process.env.KB_TEST_S3_REGION ??= 'us-east-1';
  process.env.KB_TEST_S3_BUCKET ??= 'kb-test';
  process.env.KB_TEST_S3_ACCESS_KEY ??= 'minioadmin';
  process.env.KB_TEST_S3_SECRET_KEY ??= 'minioadmin';

  await mkdir(evidenceDir, { recursive: true });
  app = await startB06aApp({
    suffix,
    workspaceId,
    memberId,
    authToken,
    withWorker: true,
  });
  const space = await api<{ id: string }>('/v1/knowledge/spaces', 'POST', {
    kind: 'space',
    name: `六项交互一致性验收-${suffix}`,
    description: '仅包含合成验收数据和受控失败任务',
    accessMode: 'workspace',
    sourceAclMode: 'inherited',
    sourcePermissionEnabled: true,
  });
  spaceId = space.id;
  await setModelBindings();
  connection = await createKnowledgeMongoConnection(process.env.KB_TEST_MONGO_URI);
  models = registerKnowledgeModels(connection);
  await seedFailureFixtures();
  cookie = await consoleCookie({ baseUrl: app.baseUrl, authToken, workspaceId });
  browser = await chromium.launch({ headless: true });
  await writeJson('baseline', {
    capturedAt: new Date().toISOString(),
    branch: 'codex/kb-six-interaction-audit-20261127',
    head: '9db31c2d3da37045484ba96b87edaf6446f35f57',
    workspaceId,
    memberId,
    spaceId,
    fixturePath,
    importedName,
    failedName,
    advancedName,
    appBaseUrl: app.baseUrl,
    fastgptSource: 'D:\\FastGPT\\FastGPT',
  });
}, 180_000);

afterAll(async () => {
  await browser?.close();
  await app?.close();
  await connection?.close();
}, 60_000);

describe('FastGPT six reported interaction gaps', () => {
  it('records URL import, retraining, training, tags, error list and sync discrepancies', async () => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      locale: 'zh-CN',
    });
    await context.addCookies([cookie]);
    const page = await context.newPage();
    page.setDefaultTimeout(25_000);
    const network = observeNetwork(page);
    const consoleErrors: string[] = [];
    const mismatches: Mismatch[] = [];
    const observations: Record<string, unknown> = {};
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });

    try {
      const importedSource = await importFixtureThroughUi(page);
      observations.importedSource = importedSource;

      await page.goto(
        `${app.baseUrl}/dataset/detail?datasetId=${spaceId}&currentTab=import&source=url`,
        { waitUntil: 'networkidle' },
      );
      const urlInputMetrics = await capture(page, 'project-url-input-1440');
      observations.urlInput = urlInputMetrics;
      const urlInputExpectations = {
        linkLabel: await page.getByText('网络链接', { exact: true }).count(),
        selectorLabel: await page.getByText('选择器', { exact: true }).count(),
        tutorialLink: await page.getByRole('link', { name: '使用教程' }).count(),
        textareaRows: await page.locator('textarea').first().getAttribute('rows'),
      };
      observations.urlInputExpectations = urlInputExpectations;
      if (
        urlInputExpectations.linkLabel !== 1 ||
        urlInputExpectations.selectorLabel !== 1 ||
        urlInputExpectations.tutorialLink !== 1 ||
        urlInputExpectations.textareaRows !== '10'
      ) {
        mismatches.push({
          id: 'UI-URL-INPUT-001',
          area: '网页链接输入页',
          severity: 'P1',
          expected: { linkLabel: '网络链接', selectorLabel: '选择器', tutorial: 1, rows: '10' },
          actual: urlInputExpectations,
          evidence: 'project-url-input-1440.png',
        });
      }

      await page.locator('textarea').first().fill(urlFixture);
      await page.getByRole('button', { name: '下一步' }).click();
      await playwrightExpect(page.getByText('数据处理方式设置', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: '下一步' }).click();
      await playwrightExpect(page.getByText('数据预览', { exact: true }).first()).toBeVisible();

      await page.locator('.kb2-local-file-row').filter({ hasText: urlFixture }).click();
      await playwrightExpect(page.locator('.kb2-chunk-preview').first()).toBeVisible({
        timeout: 60_000,
      });
      const urlPreviewMetrics = await capture(page, 'project-url-preview-1440');
      observations.urlPreview = urlPreviewMetrics;
      const hasTwoPanePreview =
        (await page.locator('.kb2-local-file-preview').count()) === 1 &&
        (await page.getByText('文件列表', { exact: true }).count()) === 1 &&
        (await page.getByText('分块预览', { exact: true }).count()) === 1;
      if (!hasTwoPanePreview) {
        mismatches.push({
          id: 'UI-URL-PREVIEW-001',
          area: '网页链接数据预览',
          severity: 'P1',
          expected: '左侧文件列表、右侧分块预览',
          actual: {
            previewSections: await page.locator('.kb2-url-preview').count(),
            fileList: await page.getByText('文件列表', { exact: true }).count(),
            chunkPreview: await page.getByText('分块预览', { exact: true }).count(),
          },
          evidence: 'project-url-preview-1440.png',
        });
      }
      await page.getByRole('button', { name: '下一步' }).click();
      const urlConfirmMetrics = await capture(page, 'project-url-confirm-1440');
      observations.urlConfirm = urlConfirmMetrics;
      const urlConfirmHeaders = await page.getByRole('columnheader').allTextContents();
      if (JSON.stringify(urlConfirmHeaders) !== JSON.stringify(['来源名', '状态', '操作'])) {
        mismatches.push({
          id: 'UI-URL-CONFIRM-001',
          area: '网页链接确认上传',
          severity: 'P0',
          expected: ['来源名', '状态', '操作'],
          actual: urlConfirmHeaders,
          evidence: 'project-url-confirm-1440.png',
        });
      }

      await page.goto(
        `${app.baseUrl}/dataset/detail?datasetId=${spaceId}&currentTab=import&source=reTraining&collectionId=${importedSourceId}`,
        { waitUntil: 'networkidle' },
      );
      await playwrightExpect(page.getByText('调整参数', { exact: false }).first()).toBeVisible();
      await page.getByRole('button', { name: '下一步' }).click();
      await playwrightExpect(page.getByText('文件列表', { exact: true })).toBeVisible({
        timeout: 60_000,
      });
      const retrainPreviewMetrics = await capture(page, 'project-retrain-preview-1440');
      observations.retrainPreview = retrainPreviewMetrics;
      const retrainHeaderText = await page.locator('.kb2-import-preview__header').allTextContents();
      if (retrainHeaderText.some((text) => text.includes('重训练'))) {
        mismatches.push({
          id: 'UI-RETRAIN-BANNER-001',
          area: '重训练数据预览',
          severity: 'P1',
          expected: 'FastGPT 预览页无“重训练”横幅或独立空白块',
          actual: retrainHeaderText,
          evidence: 'project-retrain-preview-1440.png',
        });
      }

      await page.goto(
        `${app.baseUrl}/dataset/detail?datasetId=${spaceId}&currentTab=collectionCard`,
        { waitUntil: 'networkidle' },
      );
      const collectionMetrics = await capture(page, 'project-collection-six-1440');
      observations.collection = collectionMetrics;

      await page.getByRole('button', { name: new RegExp(`${failedName} 的训练状态`) }).click();
      const trainingDialog = page.getByRole('dialog', { name: '训练状态' });
      await playwrightExpect(trainingDialog).toBeVisible();
      const trainingMetrics = await capture(page, 'project-training-status-1440');
      observations.training = trainingMetrics;
      const trainingText = await trainingDialog.innerText();
      const expectedTrainingTerms = ['训练状态', '异常 (1)', '内容解析中', '索引向量化', '已就绪'];
      const missingTrainingTerms = expectedTrainingTerms.filter(
        (term) => !trainingText.includes(term),
      );
      if (missingTrainingTerms.length > 0) {
        mismatches.push({
          id: 'UI-TRAINING-STATUS-001',
          area: '训练状态弹窗',
          severity: 'P1',
          expected: expectedTrainingTerms,
          actual: { missing: missingTrainingTerms, text: trainingText },
          evidence: 'project-training-status-1440.png',
        });
      }
      await trainingDialog.getByRole('tab', { name: '异常 (1)' }).click();
      await playwrightExpect(
        trainingDialog.getByRole('columnheader', { name: '分块号' }),
      ).toBeVisible();
      await playwrightExpect(
        trainingDialog.locator('.kb2-training-error-table tbody tr'),
      ).toHaveCount(1);
      const failedTrainingText = await trainingDialog.innerText();
      expect(failedTrainingText).toContain('不支持该内容类型或提供方能力。');
      expect(failedTrainingText).not.toContain('KNOWLEDGE_UNSUPPORTED_CONTENT');
      const trainingModal = trainingMetrics.layout.modal as {
        width: number;
        height: number;
      } | null;
      if (
        !trainingModal ||
        Math.abs(trainingModal.width - 712) > 7 ||
        Math.abs(trainingModal.height - 620) > 8
      ) {
        mismatches.push({
          id: 'UI-TRAINING-STATUS-SIZE-001',
          area: '训练状态弹窗尺寸',
          severity: 'P1',
          expected: '约 712×620px',
          actual: trainingModal,
          evidence: 'project-training-status-1440.png',
        });
      }
      await page.keyboard.press('Escape');

      await page.getByRole('button', { name: '训练异常列表' }).click();
      const errorDialog = page.getByRole('dialog', { name: '训练异常列表' });
      await playwrightExpect(errorDialog).toBeVisible();
      const errorMetrics = await capture(page, 'project-training-errors-1440');
      observations.trainingErrors = errorMetrics;
      const errorText = await errorDialog.innerText();
      const expectedErrorTerms = ['分块号', '训练状态', '报错信息', '操作', failedName];
      const missingErrorTerms = expectedErrorTerms.filter((term) => !errorText.includes(term));
      if (missingErrorTerms.length > 0) {
        mismatches.push({
          id: 'UI-TRAINING-ERRORS-001',
          area: '训练异常列表',
          severity: 'P1',
          expected: expectedErrorTerms,
          actual: { missing: missingErrorTerms, text: errorText },
          evidence: 'project-training-errors-1440.png',
        });
      }
      const sourceErrors = await api<{
        items: Array<{ id: string }>;
      }>(`/v1/knowledge/sources/${failedSourceId}/training-errors`, 'GET');
      expect(sourceErrors.items).toHaveLength(1);
      const retryResult = await api<{
        requested: number;
        succeeded: number;
        failed: number;
      }>(`/v1/knowledge/sources/${failedSourceId}/training-errors/retry`, 'POST', {
        errorIds: [sourceErrors.items[0]!.id],
      });
      expect(retryResult).toMatchObject({ requested: 1, succeeded: 1, failed: 0 });
      observations.trainingRetry = retryResult;
      await page.keyboard.press('Escape');

      const row = page.locator('tr').filter({ hasText: importedName }).first();
      await row.getByRole('button', { name: `${importedName} 的更多操作` }).click();
      await page.getByRole('menuitem', { name: '标签设置' }).click();
      const tagDialog = page.getByRole('dialog', { name: '标签设置' });
      await playwrightExpect(tagDialog).toBeVisible();
      const tagMetrics = await capture(page, 'project-tag-settings-empty-1440');
      observations.tagSettingsEmpty = tagMetrics;
      const addButton = tagDialog.getByRole('button', { name: /添加标签/ });
      const tagEmptyState = {
        addCount: await addButton.count(),
        addDisabled: (await addButton.count()) ? await addButton.first().isDisabled() : null,
        bottomManageCount: await tagDialog.getByText('标签管理', { exact: true }).count(),
      };
      observations.tagSettingsEmptyState = tagEmptyState;
      if (
        tagEmptyState.addCount !== 1 ||
        !tagEmptyState.addDisabled ||
        tagEmptyState.bottomManageCount !== 0
      ) {
        mismatches.push({
          id: 'UI-TAG-SETTING-001',
          area: '零标签设置的入口和门控',
          severity: 'P1',
          expected: { addButton: 1, addDisabled: true, bottomManage: 0 },
          actual: tagEmptyState,
          evidence: 'project-tag-settings-empty-1440.png',
        });
      }
      await page.keyboard.press('Escape');

      await api(`/v1/knowledge/spaces/${spaceId}/tags`, 'POST', {
        key: `audit_tag_${suffix.toLowerCase()}`,
        label: '验收标签',
        tagType: 'array',
        required: false,
        options: ['甲', '乙'],
      });
      await page.reload({ waitUntil: 'networkidle' });
      const reloadedRow = page.locator('tr').filter({ hasText: importedName }).first();
      await reloadedRow.getByRole('button', { name: `${importedName} 的更多操作` }).click();
      await page.getByRole('menuitem', { name: '标签设置' }).click();
      const tagWithDefinitionDialog = page.getByRole('dialog', { name: '标签设置' });
      await playwrightExpect(tagWithDefinitionDialog).toBeVisible();
      const tagWithDefinitionMetrics = await capture(page, 'project-tag-settings-defined-1440');
      observations.tagSettingsDefined = tagWithDefinitionMetrics;
      const definedAddButton = tagWithDefinitionDialog.getByRole('button', { name: /添加标签/ });
      const definedState = {
        addDisabled: await definedAddButton.isDisabled(),
        bottomManageCount: await tagWithDefinitionDialog
          .getByText('标签管理', { exact: true })
          .count(),
      };
      if (definedState.bottomManageCount !== 0) {
        mismatches.push({
          id: 'UI-TAG-SETTING-002',
          area: '标签设置右下按钮',
          severity: 'P1',
          expected: '右下角无“标签管理”按钮，管理入口位于标签名称下拉',
          actual: definedState,
          evidence: 'project-tag-settings-defined-1440.png',
        });
      }
      await tagWithDefinitionDialog.getByRole('combobox', { name: '标签名称' }).click();
      await playwrightExpect(page.getByRole('menuitem', { name: '标签管理' })).toBeVisible();
      await page.keyboard.press('Escape');

      await page.goto(
        `${app.baseUrl}/dataset/detail?datasetId=${spaceId}&currentTab=collectionCard`,
        { waitUntil: 'networkidle' },
      );
      const syncMetrics = await capture(page, 'project-sync-1440');
      observations.sync = syncMetrics;
      const infoText = await page.locator('.kb2-info-panel').innerText();
      const syncText = {
        questionMark: await page
          .locator('.kb2-info-panel')
          .getByTitle('开启后，知识库内支持同步的数据源会按连接器配置自动同步。')
          .count(),
        standaloneAutoSync: await page
          .locator('.kb2-info-panel')
          .getByText('自动同步', { exact: true })
          .count(),
        text: infoText,
      };
      observations.syncText = syncText;
      if (syncText.questionMark !== 0 || syncText.standaloneAutoSync !== 0) {
        mismatches.push({
          id: 'UI-SYNC-LABEL-001',
          area: '定时同步信息架构',
          severity: 'P1',
          expected: { questionMark: 0, standaloneAutoSync: 0 },
          actual: syncText,
          evidence: 'project-sync-1440.png',
        });
      }

      const advancedStatusButton = page.getByRole('button', {
        name: new RegExp(`${advancedName} 的训练状态`),
      });
      observations.advancedStatusButtonCount = await advancedStatusButton.count();
      if (observations.advancedStatusButtonCount !== 1) {
        mismatches.push({
          id: 'UI-TRAINING-ADVANCED-ENTRY-001',
          area: '复合索引训练状态入口',
          severity: 'P2',
          expected: 1,
          actual: observations.advancedStatusButtonCount,
          evidence: 'project-collection-six-1440.png',
        });
      } else {
        await advancedStatusButton.click();
        const advancedTrainingDialog = page.getByRole('dialog', { name: '训练状态' });
        await playwrightExpect(advancedTrainingDialog).toBeVisible();
        await playwrightExpect(
          advancedTrainingDialog.getByText('内容解析中', { exact: true }),
        ).toBeVisible();
        const advancedTrainingText = await advancedTrainingDialog.innerText();
        observations.advancedTrainingText = advancedTrainingText;
        for (const term of ['内容解析中', '图片索引生成', '自动索引生成', '索引向量化', '已就绪']) {
          if (!advancedTrainingText.includes(term)) {
            mismatches.push({
              id: `UI-TRAINING-ADVANCED-${term}`,
              area: '复合索引训练阶段',
              severity: 'P1',
              expected: term,
              actual: advancedTrainingText,
              evidence: 'project-training-advanced-1440.png',
            });
          }
        }
        await capture(page, 'project-training-advanced-1440');
        await page.keyboard.press('Escape');
      }

      const openapi = JSON.parse(
        await readFile(join(root, 'packages/contracts/openapi/openapi.json'), 'utf8'),
      ) as { paths?: Record<string, unknown> };
      const paths = Object.keys(openapi.paths ?? {});
      observations.contract = {
        urlImport: paths.filter((path) => path.includes('/imports/url')),
        retrain: paths.filter((path) => path.includes('/retrain')),
        sourceTagAssignments: paths.filter((path) => path.includes('tag-assignments')),
        datasetTrainingErrors: paths.filter(
          (path) => path.includes('training') && path.includes('error'),
        ),
        jobActions: paths.filter((path) => path.includes('/jobs/{jobId}/')),
      };
    } finally {
      await writeJson('observations', observations);
      await writeJson('network', network);
      await writeJson('console-errors', consoleErrors);
      await writeJson('mismatches', mismatches);
      await context.close();
    }

    expect(consoleErrors).toEqual([]);
    expect(mismatches).toEqual([]);
  }, 300_000);
});
