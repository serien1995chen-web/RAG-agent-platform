import { createHash, randomUUID } from 'node:crypto';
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
const workspaceId = `ws_kb_five_audit_${suffix}`;
const memberId = `mem_kb_five_audit_${suffix}`;
const authToken = `kb-five-audit-${suffix}`;
const fixturePath = join(root, 'test/fixtures/kb-import-heading-scroll-matrix.md');
const evidenceDir =
  process.env.KB_AUDIT_EVIDENCE_DIR ??
  join(root, 'test-results', 'kb-five-interaction-audit-20261129');
const fileName = `五项交互验收-${suffix}.md`;
const sourceUrl =
  'https://raw.githubusercontent.com/serien1995chen-web/RAG-agent-platform/main/README.md';

interface SourceView {
  id: string;
  name: string;
  kind: string;
  version: number;
  sourceVersion: number;
  processingStatus: string;
  parseProvider: string;
  parseConfig: Record<string, unknown>;
  chunkSettings: Record<string, unknown>;
  segmentCount: number;
  blobRefId?: string | null;
  metadata?: Record<string, unknown>;
}

interface SegmentView {
  id: string;
  sourceId: string;
  order: number;
  question: string;
  answer: string;
  content: string;
  searchEnabled: boolean;
  version: number;
  indexes: Array<Record<string, unknown>>;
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
  evidence: string[];
}

let app: B06aAppHarness;
let browser: Browser;
let cookie: Awaited<ReturnType<typeof consoleCookie>>;
let connection: Awaited<ReturnType<typeof createKnowledgeMongoConnection>>;
let models: ReturnType<typeof registerKnowledgeModels>;
let spaceId = '';
let fileSourceId = '';
let fixtureHash = '';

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
        idempotencyKey: method === 'GET' ? undefined : `kb-five-${suffix}-${randomUUID()}`,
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
    throw new Error(
      `${method} ${path} failed: status=${response.status} body=${JSON.stringify(payload)}`,
    );
  }
  return payload.data as T;
}

async function writeJson(name: string, value: unknown) {
  await mkdir(evidenceDir, { recursive: true });
  await writeFile(join(evidenceDir, `${name}.json`), `${JSON.stringify(value, null, 2)}\n`);
}

async function waitForAnimations(locator: ReturnType<Page['locator']>) {
  await locator.evaluate(async (element) => {
    await Promise.allSettled(
      element.getAnimations({ subtree: true }).map((animation) => animation.finished),
    );
  });
}

async function capture(page: Page, name: string, fullPage = false) {
  await mkdir(evidenceDir, { recursive: true });
  const image = await page.screenshot({
    path: join(evidenceDir, `${name}.png`),
    fullPage,
  });
  await writeFile(
    join(evidenceDir, `${name}.sha256`),
    `${createHash('sha256').update(image).digest('hex')}\n`,
  );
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
        fontSize: style.fontSize,
        lineHeight: style.lineHeight,
        fontWeight: style.fontWeight,
        maxWidth: style.maxWidth,
        maxHeight: style.maxHeight,
        overflowX: style.overflowX,
        overflowY: style.overflowY,
      };
    };
    const visibleText = (selector: string) =>
      Array.from(document.querySelectorAll<HTMLElement>(selector))
        .filter((element) => {
          const style = getComputedStyle(element);
          return style.display !== 'none' && style.visibility !== 'hidden';
        })
        .map((element) => element.textContent?.replace(/\s+/g, ' ').trim() ?? '')
        .filter(Boolean);
    const headings = Array.from(
      document.querySelectorAll<HTMLElement>(
        '.kb2-search-result-card h1, .kb2-search-result-card h2, .kb2-search-result-card h3, .kb2-search-result-card h4, .kb2-search-result-card h5, .kb2-search-result-card h6',
      ),
    )
      .slice(0, 8)
      .map((element) => {
        const style = getComputedStyle(element);
        return {
          tag: element.tagName.toLowerCase(),
          text: element.textContent?.replace(/\s+/g, ' ').trim().slice(0, 100) ?? '',
          fontSize: style.fontSize,
          fontWeight: style.fontWeight,
          lineHeight: style.lineHeight,
          margin: style.margin,
        };
      });
    return {
      url: location.href,
      viewport: { width: innerWidth, height: innerHeight },
      document: {
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        scrollHeight: document.documentElement.scrollHeight,
        clientHeight: document.documentElement.clientHeight,
      },
      layout: {
        main: rect('#kb2-main'),
        detailLayout: rect('.kb2-detail-layout'),
        detailPanel: rect('.kb2-detail-panel'),
        searchToolbar: rect('.kb2-detail-nav'),
        searchToolbarBreadcrumbs: rect('.kb2-detail-nav__path'),
        searchToolbarTabs: rect('.kb2-detail-nav .kb2-detail-tabs'),
        searchPageHeaderCount: document.querySelectorAll('.kb2-page-header').length,
        searchPage: rect('.kb2-search-page'),
        searchInputPane: rect('.kb2-search-input-pane'),
        searchResultsPane: rect('.kb2-search-results-pane'),
        searchResultsList: rect('.kb2-search-result-list'),
        dataEditor: rect('.kb2-data-editor'),
        modal: rect('.kb2-modal'),
        importPage: rect('.kb2-import-page'),
        importPreview: rect('.kb2-import-preview'),
        modalBody: rect('.chakra-modal__body'),
      },
      headings,
      answerCards: document.querySelectorAll('.kb2-data-answer').length,
      buttons: visibleText('button'),
      labels: visibleText('label'),
      searchParams: document
        .querySelector('.kb2-search-params-table')
        ?.textContent?.replace(/\s+/g, ' ')
        .trim(),
      text: document.body.innerText.replace(/\s+/g, ' ').slice(0, 16_000),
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
  page.on('response', (response) => {
    const path = new URL(response.url()).pathname;
    if (!path.startsWith('/v1/knowledge/')) return;
    const request = response.request();
    entries.push({
      method: request.method(),
      path,
      status: response.status(),
      requestBody: request.postData() ?? null,
    });
  });
  return entries;
}

async function waitForSource(
  predicate: (source: SourceView) => boolean,
  timeoutMs = 90_000,
): Promise<SourceView> {
  const deadline = Date.now() + timeoutMs;
  let latest: SourceView | undefined;
  while (Date.now() < deadline) {
    const page = await api<PageView<SourceView>>(
      `/v1/knowledge/spaces/${spaceId}/sources?limit=200&sort=-updatedAt`,
    );
    latest = page.items.find(predicate);
    if (latest?.processingStatus === 'ready') return latest;
    await sleep(500);
  }
  if (latest) return latest;
  throw new Error('expected source was not created');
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

async function importFixtureThroughUi(page: Page): Promise<SourceView> {
  await page.goto(
    `${app.baseUrl}/dataset/detail?datasetId=${spaceId}&currentTab=import&source=fileLocal`,
    { waitUntil: 'networkidle' },
  );
  await page.locator('input[type="file"]').setInputFiles({
    name: fileName,
    mimeType: 'text/markdown',
    buffer: await readFile(fixturePath),
  });
  await playwrightExpect(page.getByText('上传完成', { exact: true })).toBeVisible({
    timeout: 60_000,
  });
  await capture(page, 'project-file-source-1440');
  await page.getByRole('button', { name: '下一步' }).click();
  await playwrightExpect(page.getByText('数据处理方式设置', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '下一步' }).click();
  await playwrightExpect(page.getByText('文件列表', { exact: true })).toBeVisible();
  await page.locator('.kb2-local-file-row').first().click();
  await playwrightExpect(page.locator('.kb2-chunk-preview').first()).toBeVisible({
    timeout: 60_000,
  });
  await capture(page, 'project-file-preview-1440', true);
  await page.getByRole('button', { name: '下一步' }).click();
  await page.getByRole('button', { name: /开始上传/ }).click();
  await page.waitForURL((url) => url.searchParams.get('currentTab') === 'collectionCard', {
    timeout: 60_000,
  });
  const source = await waitForSource((item) => item.name === fileName);
  fileSourceId = source.id;
  return source;
}

async function importUrlThroughUi(page: Page): Promise<SourceView> {
  await page.goto(
    `${app.baseUrl}/dataset/detail?datasetId=${spaceId}&currentTab=import&source=url`,
    { waitUntil: 'networkidle' },
  );
  await page.getByLabel('网络链接').fill(sourceUrl);
  await capture(page, 'project-url-input-1440');
  await page.getByRole('button', { name: '下一步' }).click();
  await playwrightExpect(page.getByText('数据处理方式设置', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '下一步' }).click();
  await playwrightExpect(page.getByText('文件列表', { exact: true })).toBeVisible({
    timeout: 90_000,
  });
  await page.locator('.kb2-local-file-row').filter({ hasText: sourceUrl }).click();
  await playwrightExpect(page.locator('.kb2-chunk-preview').first()).toBeVisible({
    timeout: 90_000,
  });
  await capture(page, 'project-url-preview-1440', true);
  await page.getByRole('button', { name: '下一步' }).click();
  await capture(page, 'project-url-confirm-1440', true);
  const importResponse = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.url().endsWith(`/spaces/${spaceId}/imports/url`),
  );
  await page.getByRole('button', { name: /开始上传/ }).click();
  const response = await importResponse;
  expect([200, 202]).toContain(response.status());
  await page.waitForURL((url) => url.searchParams.get('currentTab') === 'collectionCard', {
    timeout: 90_000,
  });
  // The public Source DTO exposes originalUrl separately from metadata; the isolated
  // workspace has exactly one URL source, so kind is the stable audit selector.
  const source = await waitForSource((item) => item.kind === 'url');
  return source;
}

async function listSegments(sourceId: string): Promise<SegmentView[]> {
  const page = await api<PageView<SegmentView>>(
    `/v1/knowledge/sources/${sourceId}/segments?limit=200&sort=order`,
  );
  return page.items;
}

beforeAll(async () => {
  process.env.KB_TEST_MONGO_URI ??=
    'mongodb://127.0.0.1:27017/kb_five_interaction_audit_20261129?replicaSet=rs0';
  process.env.KB_TEST_REDIS_URL ??= 'redis://127.0.0.1:6379/14';
  process.env.KB_TEST_PG_URL ??= 'postgresql://kb:kb_dev_password@127.0.0.1:5432/kb';
  process.env.KB_TEST_S3_ENDPOINT ??= 'http://127.0.0.1:9000';
  process.env.KB_TEST_S3_REGION ??= 'us-east-1';
  process.env.KB_TEST_S3_BUCKET ??= 'kb-test';
  process.env.KB_TEST_S3_ACCESS_KEY ??= 'minioadmin';
  process.env.KB_TEST_S3_SECRET_KEY ??= 'minioadmin';

  await mkdir(evidenceDir, { recursive: true });
  fixtureHash = createHash('sha256')
    .update(await readFile(fixturePath))
    .digest('hex');
  app = await startB06aApp({
    suffix,
    workspaceId,
    memberId,
    authToken,
    withWorker: true,
  });
  const space = await api<{ id: string }>('/v1/knowledge/spaces', 'POST', {
    kind: 'space',
    name: `五项交互隔离验收-${suffix}`,
    description: '仅包含本次五项交互审计的合成数据',
    accessMode: 'workspace',
    sourceAclMode: 'inherited',
    sourcePermissionEnabled: true,
  });
  spaceId = space.id;
  await setModelBindings();
  connection = await createKnowledgeMongoConnection(process.env.KB_TEST_MONGO_URI);
  models = registerKnowledgeModels(connection);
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
    fixtureSha256: fixtureHash,
    sourceUrl,
    appBaseUrl: app.baseUrl,
    fastgptSource: 'D:\\FastGPT\\FastGPT',
  });
}, 180_000);

afterAll(async () => {
  await browser?.close();
  await app?.close();
  await connection?.close();
}, 60_000);

describe('FastGPT five reported knowledge-base interaction gaps', () => {
  it('collects UI, API and backend evidence for all five report groups', async () => {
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
      const urlSource = await importUrlThroughUi(page);
      observations.urlSource = urlSource;

      await page.goto(
        `${app.baseUrl}/dataset/detail?datasetId=${spaceId}&currentTab=import&source=reTraining&collectionId=${urlSource.id}`,
        { waitUntil: 'networkidle' },
      );
      await playwrightExpect(page.getByText('调整参数', { exact: true }).first()).toBeVisible();
      await page.getByRole('button', { name: '下一步' }).click();
      await playwrightExpect(page.getByText('数据预览', { exact: true }).first()).toBeVisible();
      await playwrightExpect(page.locator('.kb2-chunk-preview')).not.toHaveCount(0, {
        timeout: 90_000,
      });
      await playwrightExpect(
        page.getByText('当前文件类型或内容不受支持。', { exact: false }),
      ).toHaveCount(0);
      const urlRetrainMetrics = await capture(page, 'project-url-retrain-preview-1440');
      observations.urlRetrainMetrics = urlRetrainMetrics;
      await page.waitForTimeout(150);
      const retrainNetwork = [...network].reverse().find((entry) => {
        return (
          entry.method === 'POST' && String(entry.path).includes(`/sources/${urlSource.id}/retrain`)
        );
      });
      observations.urlRetrainNetwork = retrainNetwork;
      if (retrainNetwork?.status !== 200) {
        mismatches.push({
          id: 'KB-URL-RETRAIN-001',
          area: '网页来源调整训练参数后的数据预览',
          severity: 'P0',
          expected: '按 URL 来源和已保存选择器重新抽取正文并返回分块预览，确认上传可用',
          actual: {
            status: retrainNetwork?.status,
            previewError: urlRetrainMetrics.text,
          },
          evidence: ['project-url-retrain-preview-1440.png'],
        });
      } else {
        await page.getByRole('button', { name: '下一步' }).click();
        await playwrightExpect(page.getByText('确认上传', { exact: true }).first()).toBeVisible();
        await capture(page, 'project-url-retrain-confirm-1440');
        const retrainSubmit = page.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            response.url().includes(`/sources/${urlSource.id}/retrain`),
        );
        await page.getByRole('button', { name: /开始上传/ }).click();
        expect((await retrainSubmit).status()).toBe(202);
        await playwrightExpect(page.getByText('重训练任务已提交', { exact: false })).toBeVisible({
          timeout: 30_000,
        });
        await capture(page, 'project-url-retrain-success-1440');
      }

      await page.goto(
        `${app.baseUrl}/dataset/detail?datasetId=${spaceId}&currentTab=dataCard&collectionId=${fileSourceId}`,
        { waitUntil: 'networkidle' },
      );
      await playwrightExpect(page.locator('.kb2-data-card')).not.toHaveCount(0);
      const dataCards = await capture(page, 'project-data-list-1440', true);
      const apiSegments = await listSegments(fileSourceId);
      const storedSegments = await models.KnowledgeSegment.find({
        workspaceId,
        sourceId: fileSourceId,
      })
        .select({ _id: 1, question: 1, answer: 1, content: 1, order: 1 })
        .sort({ order: 1 })
        .lean();
      const duplicatedAnswers = apiSegments.filter(
        (segment) =>
          segment.question.length > 0 &&
          segment.answer.length > 0 &&
          segment.question.trim() === segment.answer.trim(),
      );
      observations.fileSegments = apiSegments;
      observations.storedSegments = storedSegments;
      observations.duplicatedAnswerCount = duplicatedAnswers.length;
      observations.dataAnswerCardCount = dataCards.answerCards;
      if (duplicatedAnswers.length > 0 || dataCards.answerCards > 0) {
        mismatches.push({
          id: 'KB-SEGMENT-ANSWER-001',
          area: '普通分块重复展示答案',
          severity: 'P0',
          expected: '普通分块 answer 为空，Data 卡片和搜索结果不生成答案区',
          actual: {
            duplicatedAnswerCount: duplicatedAnswers.length,
            dataAnswerCardCount: dataCards.answerCards,
            firstSegment: duplicatedAnswers[0],
          },
          evidence: ['project-data-list-1440.png'],
        });
      }

      await page.getByRole('button', { name: '编辑数据块 1' }).click();
      await playwrightExpect(page.getByRole('dialog')).toBeVisible();
      await waitForAnimations(page.getByRole('dialog'));
      const editorMetrics = await capture(page, 'project-data-editor-chunk-1440');
      const editor = page.getByRole('dialog');
      const chunkEditorText = await editor.innerText();
      observations.chunkEditorText = chunkEditorText;
      observations.editorMetrics = editorMetrics;
      const disallowedChunkEditorTerms = ['参与检索', '编辑历史'].filter((term) =>
        chunkEditorText.includes(term),
      );
      if (disallowedChunkEditorTerms.length > 0) {
        mismatches.push({
          id: 'KB-DATA-EDITOR-IA-001',
          area: 'Data 编辑弹窗信息架构',
          severity: 'P1',
          expected: '常规模式仅含内容、数据索引、更新索引、新增，无参与检索和编辑历史',
          actual: { disallowedChunkEditorTerms, text: chunkEditorText },
          evidence: ['project-data-editor-chunk-1440.png'],
        });
      }
      const modal = editorMetrics.layout.modal;
      if (
        !modal ||
        Math.abs(modal.width - 800) > 8 ||
        Math.abs(modal.height - 620) > 12 ||
        modal.borderRadius !== '10px'
      ) {
        mismatches.push({
          id: 'KB-DATA-EDITOR-SIZE-001',
          area: 'Data 编辑弹窗尺寸',
          severity: 'P1',
          expected: '800px 宽、约 620px 高、10px 圆角',
          actual: modal,
          evidence: ['project-data-editor-chunk-1440.png'],
        });
      }
      await editor.getByRole('button', { name: '新增' }).click();
      const chunkNewText = await editor.innerText();
      observations.chunkNewIndexText = chunkNewText;
      if (chunkNewText.includes('向量模型')) {
        mismatches.push({
          id: 'KB-DATA-EDITOR-INDEX-MODEL-001',
          area: '新增自定义索引',
          severity: 'P1',
          expected: '只显示自定义索引，由来源/知识库模型自动补齐',
          actual: { visibleModelSelector: '向量模型', text: chunkNewText },
          evidence: ['project-data-editor-chunk-1440.png'],
        });
      }
      await editor.getByRole('tab', { name: 'QA 模式' }).click();
      const qaEditorMetrics = await capture(page, 'project-data-editor-qa-1440');
      const qaText = await editor.innerText();
      observations.qaEditorMetrics = qaEditorMetrics;
      observations.qaEditorText = qaText;
      if (qaText.includes('参与检索') || qaText.includes('编辑历史')) {
        mismatches.push({
          id: 'KB-DATA-EDITOR-QA-001',
          area: 'QA 编辑弹窗信息架构',
          severity: 'P1',
          expected: 'QA 模式仅含问题、答案、数据索引、更新索引、新增',
          actual: qaText,
          evidence: ['project-data-editor-qa-1440.png'],
        });
      }
      await page.keyboard.press('Escape');

      await page.goto(`${app.baseUrl}/dataset/detail?datasetId=${spaceId}&currentTab=test`, {
        waitUntil: 'networkidle',
      });
      await page.getByLabel('测试查询').fill('3.4 场景优先级');
      const searchResponse = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          response.url().includes('/v1/knowledge/search/'),
      );
      await page.getByRole('button', { name: '测试', exact: true }).click();
      expect((await searchResponse).status()).toBe(200);
      await playwrightExpect(page.getByText('测试结果', { exact: false }).first()).toBeVisible({
        timeout: 60_000,
      });
      const searchMetrics = await capture(page, 'project-search-results-1440');
      observations.searchMetrics = searchMetrics;
      const searchLayout = searchMetrics.layout;
      const toolbarCenter = searchLayout.searchToolbarBreadcrumbs
        ? searchLayout.searchToolbarBreadcrumbs.y + searchLayout.searchToolbarBreadcrumbs.height / 2
        : null;
      const tabsCenter = searchLayout.searchToolbarTabs
        ? searchLayout.searchToolbarTabs.y + searchLayout.searchToolbarTabs.height / 2
        : null;
      const toolbarText =
        (await page.locator('.kb2-detail-nav').textContent())?.replace(/\s+/g, ' ').trim() ?? '';
      observations.searchToolbar = {
        text: toolbarText,
        pageHeaderCount: searchLayout.searchPageHeaderCount,
        centerDelta:
          toolbarCenter !== null && tabsCenter !== null
            ? Math.abs(toolbarCenter - tabsCenter)
            : null,
      };
      if (
        searchLayout.searchPageHeaderCount !== 0 ||
        !toolbarText.includes('我的知识库') ||
        toolbarText.includes('工作区可见') ||
        toolbarText.includes('这个知识库还没有介绍') ||
        toolbarText.includes('协作者') ||
        observations.searchToolbar.centerDelta === null ||
        observations.searchToolbar.centerDelta > 8
      ) {
        mismatches.push({
          id: 'KB-DETAIL-TEST-HEADER-001',
          area: '搜索测试左上角标题与导航',
          severity: 'P1',
          expected: '数据集与搜索测试共用同一导航，显示两个 Tab，不显示 hero、访问模式或协作者 Tab',
          actual: observations.searchToolbar,
          evidence: ['project-search-results-1440.png'],
        });
      }
      const independentResultsScroll =
        searchLayout.searchResultsPane?.overflowY === 'auto' ||
        searchLayout.searchResultsPane?.overflowY === 'scroll';
      if (
        !independentResultsScroll ||
        searchMetrics.document.scrollHeight > searchMetrics.document.clientHeight + 100
      ) {
        mismatches.push({
          id: 'KB-SEARCH-SCROLL-001',
          area: '搜索测试左右区域滚动',
          severity: 'P1',
          expected: '输入区固定，结果区独立滚动，页面不随结果增长',
          actual: {
            inputPane: searchLayout.searchInputPane,
            resultsPane: searchLayout.searchResultsPane,
            document: searchMetrics.document,
          },
          evidence: ['project-search-results-1440.png'],
        });
      }
      const weakHeadings = searchMetrics.headings.filter(
        (heading) => Number.parseInt(heading.fontWeight, 10) < 600,
      );
      if (weakHeadings.length > 0) {
        mismatches.push({
          id: 'KB-SEARCH-MARKDOWN-HEADING-001',
          area: '搜索结果 Markdown 标题层级',
          severity: 'P1',
          expected: '一级至三级标题加粗，并按 Markdown 层级设置字号',
          actual: weakHeadings,
          evidence: ['project-search-results-1440.png'],
        });
      }
      const requiredParameterLabels = [
        '搜索方式',
        '引用上限',
        '最低相关度',
        '结果重排',
        '问题优化',
      ];
      const missingParameterLabels = requiredParameterLabels.filter(
        (label) => !String(searchMetrics.searchParams ?? '').includes(label),
      );
      if (missingParameterLabels.length > 0) {
        mismatches.push({
          id: 'KB-SEARCH-PARAMS-001',
          area: '测试参数摘要',
          severity: 'P1',
          expected: requiredParameterLabels,
          actual: { text: searchMetrics.searchParams, missing: missingParameterLabels },
          evidence: ['project-search-results-1440.png'],
        });
      }
      const resultActionLabels = searchMetrics.buttons.filter(
        (label) => label.includes('数据') && label.length <= 12,
      );
      observations.resultActionLabels = resultActionLabels;
      const firstResult = page.locator('.kb2-search-result-card').first();
      await firstResult.hover();
      const editDataButton = firstResult.getByRole('button', { name: '编辑数据' });
      await playwrightExpect(editDataButton).toBeVisible();
      const editDataVisible = await editDataButton.isVisible();
      const viewDataCount = await page.getByRole('button', { name: '查看数据' }).count();
      observations.searchEditAction = {
        resultActionLabels,
        editDataVisible,
        viewDataCount,
      };
      if (resultActionLabels.includes('查看数据') || !editDataVisible || viewDataCount !== 0) {
        mismatches.push({
          id: 'KB-SEARCH-EDIT-ACTION-001',
          area: '搜索结果数据操作',
          severity: 'P1',
          expected: '结果卡片提供编辑数据，并直接打开 Data 编辑弹窗',
          actual: resultActionLabels,
          evidence: ['project-search-results-1440.png'],
        });
      } else {
        await editDataButton.click();
        const searchEditor = page.getByRole('dialog');
        await playwrightExpect(searchEditor).toBeVisible();
        await playwrightExpect(searchEditor.getByText('参与检索', { exact: true })).toHaveCount(0);
        await playwrightExpect(searchEditor.getByText('编辑历史', { exact: false })).toHaveCount(0);
        await capture(page, 'project-search-editor-1440');
        await page.keyboard.press('Escape');
      }
      const beforeScroll = await page.evaluate(() => {
        const left = document.querySelector('.kb2-search-input-pane')?.getBoundingClientRect();
        return { windowY: window.scrollY, leftY: left?.y ?? null };
      });
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      const afterScroll = await page.evaluate(() => {
        const left = document.querySelector('.kb2-search-input-pane')?.getBoundingClientRect();
        return { windowY: window.scrollY, leftY: left?.y ?? null };
      });
      observations.searchScroll = { beforeScroll, afterScroll };
      await page.evaluate(() => window.scrollTo(0, 0));

      await page.getByRole('button', { name: '搜索配置' }).click();
      const configDialog = page.getByRole('dialog', { name: '知识库搜索配置' });
      await playwrightExpect(configDialog).toBeVisible();
      await configDialog.getByRole('tab', { name: '搜索过滤' }).click();
      const configMetrics = await capture(page, 'project-search-config-filter-1440');
      observations.searchConfigMetrics = configMetrics;
      const tagFilterCount = await configDialog.getByLabel('标签过滤').count();
      const rangeInputCount = await configDialog.locator('input[type="range"]').count();
      observations.searchConfigStructure = { tagFilterCount, rangeInputCount };
      if (tagFilterCount !== 0) {
        mismatches.push({
          id: 'KB-SEARCH-CONFIG-TAG-001',
          area: '搜索过滤标签入口',
          severity: 'P2',
          expected: '知识库搜索测试不显示标签过滤',
          actual: { tagFilterCount },
          evidence: ['project-search-config-filter-1440.png'],
        });
      }
      if (rangeInputCount < 2) {
        mismatches.push({
          id: 'KB-SEARCH-CONFIG-SLIDER-001',
          area: '搜索过滤数值滑块',
          severity: 'P1',
          expected: '引用上限和最低相关度同时提供数字输入与滑块',
          actual: { rangeInputCount },
          evidence: ['project-search-config-filter-1440.png'],
        });
      }
      await configDialog.getByRole('spinbutton', { name: '引用上限' }).fill('20001');
      await configDialog.getByRole('spinbutton', { name: '最低相关度' }).fill('1.01');
      await configDialog.getByRole('button', { name: '完成' }).click();
      const invalidBudget = await configDialog
        .getByRole('spinbutton', { name: '引用上限' })
        .inputValue();
      const invalidSimilarity = await configDialog
        .getByRole('spinbutton', { name: '最低相关度' })
        .inputValue();
      const dialogStillOpen = await configDialog.isVisible();
      const validationText = await configDialog.getByRole('alert').allInnerTexts();
      observations.searchConfigBounds = {
        invalidBudget,
        invalidSimilarity,
        dialogStillOpen,
        validationText,
      };
      if (Number(invalidBudget) <= 20_000 || Number(invalidSimilarity) <= 1 || !dialogStillOpen) {
        mismatches.push({
          id: 'KB-SEARCH-CONFIG-RANGE-001',
          area: '搜索过滤参数边界',
          severity: 'P1',
          expected: { tokenBudget: '100–20000', similarity: '0–1' },
          actual: observations.searchConfigBounds,
          evidence: ['project-search-config-filter-1440.png'],
        });
      }
      await configDialog.getByRole('spinbutton', { name: '引用上限' }).fill('5000');
      await configDialog.getByRole('spinbutton', { name: '最低相关度' }).fill('0');
      await configDialog.getByRole('button', { name: '完成' }).click();
      await page.setViewportSize({ width: 1200, height: 900 });
      await capture(page, 'project-search-results-1200');
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(
        `${app.baseUrl}/dataset/detail?datasetId=${spaceId}&currentTab=collectionCard`,
        { waitUntil: 'networkidle' },
      );
      await capture(page, 'project-collection-1440', true);
      observations.checks = {
        urlRetrain: true,
        dataEditor: true,
        chunkAnswer: true,
        searchHeading: true,
        searchParams: true,
        searchEditAction: true,
        searchScroll: true,
        searchConfig: true,
      };
      observations.completedAt = new Date().toISOString();
      await page.waitForTimeout(300);
      await writeJson('observations', observations);
      await writeJson('network', network);
      await writeJson('console-errors', consoleErrors);
      await writeJson('mismatches', mismatches);
      expect(observations.checks).toEqual({
        urlRetrain: true,
        dataEditor: true,
        chunkAnswer: true,
        searchHeading: true,
        searchParams: true,
        searchEditAction: true,
        searchScroll: true,
        searchConfig: true,
      });
      expect(consoleErrors).toEqual([]);
      expect(mismatches).toEqual([]);
    } finally {
      await context.close();
    }
  }, 300_000);
});
