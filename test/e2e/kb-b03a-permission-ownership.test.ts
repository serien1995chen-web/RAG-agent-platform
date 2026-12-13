import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium, expect as playwrightExpect, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { apiHeaders, consoleCookie, startS4App, type S4AppHarness } from './s4-app-harness';
import { KnowledgeTeamRepository } from '../../packages/service/src/modules/knowledge/repository/team.repository';
import { registerKnowledgeModels } from '../../packages/service/src/shared/persistence/schemas/knowledge-index';
import { createKnowledgeMongoConnection } from '../../packages/service/src/shared/runtime/knowledge-connections';
import { seedSpaceCollaborators } from './support-collaborator';

const root = resolve(import.meta.dirname, '../..');
const runId = process.env.B03A_RUN_ID ?? `b03a-${Date.now()}`;
const resultDir = join(root, 'test-results', 'b03a', runId, 'e2e');
const suffix = randomUUID().replaceAll('-', '').slice(0, 10);
const workspaceId = `ws_b03a_ui_${suffix}`;
const ownerMemberId = `mem_b03a_owner_${suffix}`;
const viewerMemberId = `mem_b03a_viewer_${suffix}`;
const ownerToken = `b03a-owner-${suffix}`;
const viewerToken = `b03a-viewer-${suffix}`;

let ownerApp: S4AppHarness;
let viewerApp: S4AppHarness;
let ownerCookie: Awaited<ReturnType<typeof consoleCookie>>;
let viewerCookie: Awaited<ReturnType<typeof consoleCookie>>;
let browser: Browser;
let teamConnection: Awaited<ReturnType<typeof createKnowledgeMongoConnection>>;
let teams: KnowledgeTeamRepository;

type ApiResult<T = Record<string, unknown>> = {
  status: number;
  payload: { success?: boolean; data?: T; error?: { code?: string } };
};

async function api<T = Record<string, unknown>>(
  path: string,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  body?: unknown,
): Promise<ApiResult<T>> {
  const response = await fetch(`${ownerApp.baseUrl}${path}`, {
    method,
    headers: {
      ...apiHeaders({
        authToken: ownerToken,
        workspaceId,
        idempotencyKey: method === 'GET' ? undefined : `b03a-${method}-${randomUUID()}`,
      }),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, payload: (await response.json()) as ApiResult<T>['payload'] };
}

async function createSpace(name: string) {
  return api<{ id: string; version: number }>('/v1/knowledge/spaces', 'POST', {
    kind: 'space',
    parentSpaceId: null,
    name,
    description: `B03A UI ${name}`,
    iconKey: 'book-open',
    accessMode: 'workspace',
    sourceAclMode: 'enforced',
    sourcePermissionEnabled: true,
  });
}

async function createTextSource(spaceId: string, name: string) {
  return api<{ id: string; version: number; permissionRevision: number }>(
    `/v1/knowledge/spaces/${spaceId}/sources`,
    'POST',
    { kind: 'text', name },
  );
}

async function createTeamDepartment(name: string) {
  const result = await api<{ departmentId: string; version: number }>(
    `/v1/knowledge/teams/${workspaceId}/departments`,
    'POST',
    { name, description: `${name} description`, parentDepartmentId: null },
  );
  expect(result.status).toBe(201);
  return result.payload.data!;
}

async function createTeamGroup(name: string) {
  const result = await api<{ groupId: string; version: number }>(
    `/v1/knowledge/teams/${workspaceId}/groups`,
    'POST',
    { name },
  );
  expect(result.status).toBe(201);
  return result.payload.data!;
}

async function seedTeamMember(accountId: string, name: string) {
  return teams.resolveAccount(
    workspaceId,
    { accountId, name },
    {
      workspaceId,
      memberId: accountId,
      requestId: `request-${accountId}-${suffix}`,
      traceId: `trace-${accountId}-${suffix}`,
      scopes: ['knowledge:read', 'knowledge:write', 'knowledge:manage'],
      isWorkspaceOwner: false,
    },
    true,
  );
}

async function deleteSpace(spaceId: string) {
  const current = await api<{ version: number; referenceRevision: number }>(
    `/v1/knowledge/spaces/${spaceId}`,
    'GET',
  );
  if (current.status === 404 || !current.payload.data) return;
  await api(`/v1/knowledge/spaces/${spaceId}`, 'DELETE', {
    version: current.payload.data.version,
    expectedReferenceRevision: current.payload.data.referenceRevision ?? 0,
    referenceStrategy: 'block',
  });
}

async function newPage(cookie: Awaited<ReturnType<typeof consoleCookie>>) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: 'zh-CN',
  });
  await context.addCookies([cookie]);
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  return { context, page, consoleErrors };
}

async function capture(testId: string, page: Page, runAssertions: () => Promise<void>) {
  try {
    await runAssertions();
  } finally {
    await page
      .screenshot({ path: join(resultDir, `${testId}.png`), fullPage: true })
      .catch(() => undefined);
  }
}

async function openSourcePermission(
  page: Page,
  spaceId: string,
  sourceName: string,
): Promise<void> {
  await page.goto(`${ownerApp.baseUrl}/dataset/detail?datasetId=${spaceId}`, {
    waitUntil: 'networkidle',
  });
  await page.getByRole('button', { name: `${sourceName} 的更多操作` }).click();
  await page.getByRole('menuitem', { name: '权限' }).click();
  await playwrightExpect(page.getByRole('dialog', { name: '权限配置' })).toBeVisible();
}

beforeAll(async () => {
  process.env.KB_TEST_MONGO_URI ??= 'mongodb://127.0.0.1:27017/kb_b03a_e2e?replicaSet=rs0';
  process.env.KB_TEST_REDIS_URL ??= 'redis://127.0.0.1:6379/0';
  process.env.KB_TEST_PG_URL ??= 'postgresql://kb:kb_dev_password@127.0.0.1:5432/kb';
  process.env.KB_TEST_S3_ENDPOINT ??= 'http://127.0.0.1:9000';
  process.env.KB_TEST_S3_REGION ??= 'us-east-1';
  process.env.KB_TEST_S3_BUCKET ??= 'kb-local';
  process.env.KB_TEST_S3_ACCESS_KEY ??= 'minioadmin';
  process.env.KB_TEST_S3_SECRET_KEY ??= 'minioadmin';
  await mkdir(resultDir, { recursive: true });
  ownerApp = await startS4App({
    suffix: `b03a-owner-${suffix}`,
    workspaceId,
    memberId: ownerMemberId,
    authToken: ownerToken,
    workspaceMemberIds: [viewerMemberId],
  });
  viewerApp = await startS4App({
    suffix: `b03a-viewer-${suffix}`,
    workspaceId,
    memberId: viewerMemberId,
    authToken: viewerToken,
    scopes: 'knowledge:read',
    isWorkspaceOwner: false,
  });
  ownerCookie = await consoleCookie({
    baseUrl: ownerApp.baseUrl,
    authToken: ownerToken,
    workspaceId,
  });
  viewerCookie = await consoleCookie({
    baseUrl: viewerApp.baseUrl,
    authToken: viewerToken,
    workspaceId,
  });
  browser = await chromium.launch({ headless: true });
  teamConnection = await createKnowledgeMongoConnection(process.env.KB_TEST_MONGO_URI);
  teams = new KnowledgeTeamRepository(teamConnection);
}, 180_000);

afterAll(async () => {
  await browser?.close();
  await ownerApp?.close();
  await viewerApp?.close();
  await teamConnection?.close();
}, 60_000);

describe('B03A ACL and ownership desktop behavior', () => {
  it('L1-B03-AUTH-001-UI01 renders the real team management workspace', async () => {
    const { context, page } = await newPage(ownerCookie);
    try {
      const owner = await seedTeamMember(ownerMemberId, 'Owner');
      await createTeamDepartment(`Engineering ${suffix}`);
      await createTeamGroup(`Reviewers ${suffix}`);
      await registerKnowledgeModels(teamConnection).KnowledgeTeam.updateOne(
        { workspaceId },
        { $set: { ownerMemberId: owner.memberId } },
      );
      await page.goto(`${ownerApp.baseUrl}/team?teamId=${encodeURIComponent(workspaceId)}`, {
        waitUntil: 'networkidle',
      });
      await capture('L1-B03-AUTH-001-UI01', page, async () => {
        await playwrightExpect(page.getByRole('heading', { name: '团队管理' })).toBeVisible();
        await playwrightExpect(page.getByRole('button', { name: /^成员 \d+$/ })).toBeVisible();
        await playwrightExpect(page.getByRole('button', { name: /^部门 \d+$/ })).toBeVisible();
        await playwrightExpect(page.getByRole('button', { name: /^群组 \d+$/ })).toBeVisible();
        await playwrightExpect(page.getByRole('button', { name: '邀请成员' })).toBeVisible();
        await playwrightExpect(page.getByRole('button', { name: '转让团队' })).toBeVisible();
        const searchBox = await page.locator('.kb2-team-search').boundingBox();
        expect(searchBox?.height).toBe(36);
        expect(searchBox?.width).toBe(200);
        const headerBox = await page.locator('.kb2-team-header').boundingBox();
        expect(headerBox?.height).toBeGreaterThanOrEqual(64);
        const statusBox = await page.locator('select[aria-label="筛选成员状态"]').boundingBox();
        const transferBox = await page.getByRole('button', { name: '转让团队' }).boundingBox();
        const inviteBox = await page.getByRole('button', { name: '邀请成员' }).boundingBox();
        expect(Math.abs((transferBox?.y ?? 0) - (searchBox?.y ?? 0))).toBeLessThanOrEqual(2);
        expect(Math.abs((inviteBox?.y ?? 0) - (statusBox?.y ?? 0))).toBeLessThanOrEqual(2);
        expect(transferBox?.x ?? 0).toBeGreaterThan((statusBox?.x ?? 0) + (statusBox?.width ?? 0));
        await playwrightExpect(page.getByRole('button', { name: '转让团队' })).toHaveCount(1);

        await page.getByRole('button', { name: /^部门 \d+$/ }).click();
        await playwrightExpect(page.getByRole('button', { name: '创建部门' })).toBeVisible();
        await playwrightExpect(page.getByRole('button', { name: '管理成员' })).toBeVisible();
        await playwrightExpect(page.getByRole('button', { name: '转让团队' })).toHaveCount(0);
        await playwrightExpect(page.getByRole('button', { name: '邀请成员' })).toHaveCount(0);
        await playwrightExpect(page.getByText('团队根部门')).toHaveCount(0);
        await playwrightExpect(page.locator('.kb2-team-path')).toBeVisible();
        const createBox = await page.getByRole('button', { name: '创建部门' }).boundingBox();
        const manageBox = await page.getByRole('button', { name: '管理成员' }).boundingBox();
        expect(Math.abs((createBox?.y ?? 0) - (manageBox?.y ?? 0))).toBeLessThanOrEqual(2);
        expect(manageBox?.x ?? 0).toBeGreaterThan((createBox?.x ?? 0) + (createBox?.width ?? 0));

        await page.getByRole('button', { name: `Engineering ${suffix} 的更多操作` }).click();
        await playwrightExpect(page.getByRole('menuitem', { name: '编辑信息' })).toBeVisible();
        await playwrightExpect(page.getByRole('menuitem', { name: '移动' })).toBeVisible();
        await playwrightExpect(page.getByRole('menuitem', { name: '删除' })).toBeVisible();
        await page.keyboard.press('Escape');
        await page
          .locator('.kb2-team-entity--link')
          .filter({ hasText: `Engineering ${suffix}` })
          .click();
        await playwrightExpect(page.locator('.kb2-department-side')).toBeVisible();
        expect((await page.locator('.kb2-department-side').boundingBox())?.width).toBe(180);
        await playwrightExpect(page.locator('.kb2-team-path')).toContainText(
          `Engineering ${suffix}`,
        );

        await page.getByRole('button', { name: /^群组 \d+$/ }).click();
        await playwrightExpect(page.getByRole('button', { name: '转让团队' })).toHaveCount(0);
        await page.getByRole('button', { name: `Reviewers ${suffix} 的更多操作` }).click();
        await playwrightExpect(page.getByRole('menuitem', { name: '编辑信息' })).toBeVisible();
        await playwrightExpect(page.getByRole('menuitem', { name: '管理成员' })).toBeVisible();
        await playwrightExpect(page.getByRole('menuitem', { name: '转让所有者' })).toBeVisible();
        await playwrightExpect(page.getByRole('menuitem', { name: '删除' })).toBeVisible();
        await page.getByRole('menuitem', { name: '管理成员' }).click();
        const dialog = page.getByRole('dialog', { name: '管理成员' });
        await playwrightExpect(dialog).toBeVisible();
        await expect
          .poll(async () => Math.round((await dialog.boundingBox())?.width ?? 0))
          .toBe(800);
        const columns = await dialog
          .locator('.kb2-member-manager')
          .evaluate((element) =>
            getComputedStyle(element).gridTemplateColumns.split(' ').filter(Boolean),
          );
        expect(columns).toHaveLength(2);
        await page.setViewportSize({ width: 390, height: 844 });
        await playwrightExpect(dialog).toBeVisible();
        const mobileColumns = await dialog
          .locator('.kb2-member-manager')
          .evaluate((element) =>
            getComputedStyle(element).gridTemplateColumns.split(' ').filter(Boolean),
          );
        expect(mobileColumns).toHaveLength(1);
        await playwrightExpect(dialog.getByRole('button', { name: '保存' })).toBeVisible();
      });
    } finally {
      await context.close();
    }
  });

  it('L1-B03-AUTH-001-UI03 matches team dialog and focus geometry', async () => {
    const { context, page, consoleErrors } = await newPage(ownerCookie);
    const target = await seedTeamMember(
      `account_team_transfer_${suffix}`,
      `Transfer target ${suffix}`,
    );
    const targetName = target.memberName;
    const owner = await seedTeamMember(ownerMemberId, 'Owner');
    await registerKnowledgeModels(teamConnection).KnowledgeTeam.updateOne(
      { workspaceId },
      { $set: { ownerMemberId: owner.memberId } },
    );
    await createTeamDepartment(`Geometry department ${suffix}`);
    await createTeamGroup(`Geometry group ${suffix}`);

    try {
      await page.goto(`${ownerApp.baseUrl}/team?teamId=${encodeURIComponent(workspaceId)}`, {
        waitUntil: 'networkidle',
      });
      await page.getByRole('button', { name: /^部门 \d+$/ }).click();
      await page.locator('.kb2-team-search input').click();
      const focusStyles = await page.locator('.kb2-team-search').evaluate((element) => ({
        wrapperShadow: getComputedStyle(element).boxShadow,
        wrapperBackground: getComputedStyle(element).backgroundColor,
        inputShadow: getComputedStyle(element.querySelector('input')!).boxShadow,
      }));
      expect(focusStyles.wrapperShadow).not.toBe('none');
      expect(focusStyles.inputShadow).not.toContain('51, 112, 255');
      expect(focusStyles.wrapperBackground).not.toBe('rgb(255, 255, 255)');

      const headerAction = page.locator('.kb2-team-table-head--department > span').last();
      const moreButton = page.getByRole('button', { name: /的更多操作$/ }).first();
      const headerBox = await headerAction.boundingBox();
      const moreBox = await moreButton.boundingBox();
      expect(
        Math.abs(
          (headerBox?.x ?? 0) +
            (headerBox?.width ?? 0) / 2 -
            ((moreBox?.x ?? 0) + (moreBox?.width ?? 0) / 2),
        ),
      ).toBeLessThanOrEqual(1);

      await page.getByRole('button', { name: '创建部门' }).click();
      const departmentDialog = page.getByRole('dialog', { name: '创建部门' });
      await playwrightExpect(departmentDialog).toBeVisible();
      await page.waitForTimeout(250);
      const titleBox = await departmentDialog.locator('header strong').boundingBox();
      const firstLabel = departmentDialog.locator('.kb2-field__label').first();
      const firstLabelBox = await firstLabel.boundingBox();
      const alignment = await departmentDialog.evaluate((element) => {
        const header = element.querySelector('header');
        const body = element.querySelector('.chakra-modal__body');
        const title = element.querySelector('header strong');
        const label = element.querySelector('.kb2-field__label');
        return {
          headerPadding: header ? getComputedStyle(header).padding : null,
          bodyPadding: body ? getComputedStyle(body).padding : null,
          headerX: header?.getBoundingClientRect().x,
          bodyX: body?.getBoundingClientRect().x,
          titleX: title?.getBoundingClientRect().x,
          labelX: label?.getBoundingClientRect().x,
        };
      });
      expect(
        Math.abs((titleBox?.x ?? 0) - (firstLabelBox?.x ?? 0)),
        JSON.stringify(alignment),
      ).toBeLessThanOrEqual(1);
      await playwrightExpect(
        departmentDialog.getByRole('button', { name: '选择部门 Logo' }),
      ).toBeVisible();
      expect(
        (await departmentDialog.locator('.kb2-department-logo').boundingBox())?.height,
      ).toBeGreaterThanOrEqual(128);
      const nameInput = departmentDialog.locator('.kb2-team-form input.kb2-input');
      const description = departmentDialog.locator('.kb2-team-form textarea');
      const nameBox = await nameInput.boundingBox();
      const descriptionBox = await description.boundingBox();
      expect(descriptionBox?.height).toBeGreaterThanOrEqual(132);
      expect(Math.abs((nameBox?.width ?? 0) - (descriptionBox?.width ?? 0))).toBeLessThanOrEqual(1);
      expect(
        await nameInput.evaluate((element) => getComputedStyle(element).backgroundColor),
      ).not.toBe('rgb(255, 255, 255)');
      await playwrightExpect(
        departmentDialog.getByRole('button', { name: '确认', exact: true }),
      ).toBeVisible();

      await page.setViewportSize({ width: 940, height: 760 });
      await playwrightExpect(departmentDialog).toBeVisible();
      await page.setViewportSize({ width: 390, height: 844 });
      await playwrightExpect(
        departmentDialog.getByRole('button', { name: '确认', exact: true }),
      ).toBeVisible();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      await departmentDialog.getByRole('button', { name: '关闭弹窗' }).click();

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByRole('button', { name: /^群组 \d+$/ }).click();
      await page.getByRole('button', { name: '创建群组' }).click();
      const groupDialog = page.getByRole('dialog', { name: '创建群组' });
      await playwrightExpect(groupDialog).toBeVisible();
      await page.waitForTimeout(250);
      const groupTitleBox = await groupDialog.locator('header strong').boundingBox();
      const groupLabelBox = await groupDialog.locator('.kb2-field__label').first().boundingBox();
      const groupAlignment = await groupDialog.evaluate((element) => {
        const header = element.querySelector('header');
        const body = element.querySelector('.chakra-modal__body');
        const title = element.querySelector('header strong');
        const label = element.querySelector('.kb2-field__label');
        return {
          headerPadding: header ? getComputedStyle(header).padding : null,
          bodyPadding: body ? getComputedStyle(body).padding : null,
          headerX: header?.getBoundingClientRect().x,
          bodyX: body?.getBoundingClientRect().x,
          titleX: title?.getBoundingClientRect().x,
          labelX: label?.getBoundingClientRect().x,
        };
      });
      expect(
        Math.abs((groupTitleBox?.x ?? 0) - (groupLabelBox?.x ?? 0)),
        JSON.stringify(groupAlignment),
      ).toBeLessThanOrEqual(1);
      await playwrightExpect(
        groupDialog.getByRole('button', { name: '确认', exact: true }),
      ).toBeVisible();
      await groupDialog.getByRole('button', { name: '关闭弹窗' }).click();

      await page.getByRole('button', { name: /^成员 \d+$/ }).click();
      await page.getByRole('button', { name: '转让团队' }).click();
      const transferDialog = page.getByRole('dialog', { name: '转让团队' });
      await playwrightExpect(transferDialog.getByText('目标所有者')).toBeVisible();
      const ownerSearch = transferDialog.getByRole('combobox', {
        name: '搜索目标所有者',
      });
      await ownerSearch.fill(targetName);
      await playwrightExpect(
        transferDialog.getByRole('option', { name: new RegExp(targetName) }),
      ).toBeVisible();
      await transferDialog.getByRole('option', { name: new RegExp(targetName) }).click();
      await playwrightExpect(
        transferDialog.getByRole('button', { name: '确认', exact: true }),
      ).toBeEnabled();
      await transferDialog.getByRole('button', { name: '确认', exact: true }).click();
      await playwrightExpect(transferDialog.getByText('确认转让团队所有权？')).toBeVisible();
      await playwrightExpect(
        transferDialog.getByRole('button', { name: '确认转让' }),
      ).toBeVisible();
      expect(consoleErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it('L1-B03-AUTH-002-UI02 saves staged Space collaborators through one bulk request', async () => {
    const { context, page, consoleErrors } = await newPage(ownerCookie);
    const name = `Space collaborator ${suffix}`;
    const candidate = await seedTeamMember(
      `account_space_candidate_${suffix}`,
      `Space candidate ${suffix}`,
    );
    const space = await createSpace(name);
    const spaceId = space.payload.data?.id ?? '';
    try {
      await page.goto(`${ownerApp.baseUrl}/dataset/list`, {
        waitUntil: 'networkidle',
      });
      await page.getByRole('button', { name: `${name} 的更多操作` }).click();
      await page.getByRole('menuitem', { name: '权限' }).click();
      const dialog = page.getByRole('dialog', { name: '管理协作者' });
      await playwrightExpect(dialog).toBeVisible();
      await expect.poll(async () => (await dialog.boundingBox())?.width).toBe(800);
      const layout = dialog.locator('.kb2-collaborator-layout');
      expect((await layout.boundingBox())?.height).toBe(500);
      expect((await dialog.locator('.kb2-collaborator-search').boundingBox())?.height).toBe(36);
      const columns = await layout.evaluate((element) =>
        getComputedStyle(element).gridTemplateColumns.split(' ').filter(Boolean),
      );
      expect(columns).toHaveLength(2);
      expect(Number.parseFloat(columns[0]!)).toBeLessThan(Number.parseFloat(columns[1]!));
      await page.setViewportSize({ width: 390, height: 844 });
      await playwrightExpect(dialog).toBeVisible();
      expect((await dialog.boundingBox())?.width).toBeLessThanOrEqual(351);
      const mobileColumns = await layout.evaluate((element) =>
        getComputedStyle(element).gridTemplateColumns.split(' ').filter(Boolean),
      );
      expect(mobileColumns).toHaveLength(1);
      await page.setViewportSize({ width: 1440, height: 900 });
      await dialog.getByRole('button', { name: '成员' }).click();
      await dialog.getByRole('button', { name: `Space candidate ${suffix}` }).click();
      await dialog.locator('.kb2-role-trigger').click();
      await page.getByRole('menuitem').filter({ hasText: '写权限' }).click();
      const saved = page.waitForResponse(
        (item) =>
          item.request().method() === 'PUT' &&
          new URL(item.url()).pathname === `/v1/knowledge/spaces/${spaceId}/collaborators`,
      );
      await dialog.getByRole('button', { name: '确认', exact: true }).click();
      expect((await saved).status()).toBe(200);
      await playwrightExpect(dialog).toHaveCount(0);
      expect(candidate.memberId).not.toBe(ownerMemberId);
      expect(consoleErrors).toEqual([]);
    } finally {
      await context.close();
      if (spaceId) await deleteSpace(spaceId);
    }
  });

  it('L1-B03-COL-004-UI01 performs the complete Source ACL transition sequence', async () => {
    const { context, page, consoleErrors } = await newPage(ownerCookie);
    const name = `ACL UI ${suffix}`;
    const sourceName = `ACL source ${suffix}`;
    const space = await createSpace(name);
    const spaceId = space.payload.data?.id ?? '';
    if (space.status !== 201) {
      throw new Error(`space create failed: ${JSON.stringify(space)}\n${ownerApp.output()}`);
    }
    const source = await createTextSource(spaceId, sourceName);
    expect(space.status).toBe(201);
    expect(source.status).toBe(201);
    try {
      await openSourcePermission(page, spaceId, sourceName);
      await capture('L1-B03-COL-004-UI01', page, async () => {
        const dialog = page.getByRole('dialog', { name: '权限配置' });
        await playwrightExpect(dialog.getByText(/ACL：/)).toBeVisible();
        const enabled = page.waitForResponse(
          (item) =>
            item.request().method() === 'POST' &&
            new URL(item.url()).pathname ===
              `/v1/knowledge/sources/${source.payload.data?.id}/permissions/enable`,
        );
        await dialog.getByRole('button', { name: '启用 Source 权限' }).click();
        expect((await enabled).status()).toBe(200);
        await playwrightExpect(dialog.getByRole('button', { name: '解除继承' })).toBeVisible();
        const form = dialog.locator('form.kb2-acl-add');
        await form.locator('select').nth(0).selectOption('member');
        await form.locator('input').fill(viewerMemberId);
        await form.locator('select').nth(1).selectOption('read');
        const saved = page.waitForResponse(
          (item) =>
            item.request().method() === 'PUT' &&
            new URL(item.url()).pathname ===
              `/v1/knowledge/resources/source/${source.payload.data?.id}/acl`,
        );
        await dialog.getByRole('button', { name: '添加 ACL', exact: true }).click();
        expect((await saved).status()).toBe(200);
        await playwrightExpect(dialog.getByText(viewerMemberId, { exact: true })).toBeVisible();
        expect(consoleErrors).toEqual([]);
      });
    } finally {
      await context.close();
      if (spaceId) await deleteSpace(spaceId);
    }
  });

  it('L1-B03-COL-004-UI02 keeps collaborator cancellation free of writes', async () => {
    const { context, page } = await newPage(ownerCookie);
    const name = `ACL error UI ${suffix}`;
    const sourceName = `ACL error source ${suffix}`;
    const space = await createSpace(name);
    const spaceId = space.payload.data?.id ?? '';
    const source = await createTextSource(spaceId, sourceName);
    await api(`/v1/knowledge/sources/${source.payload.data?.id}/permissions/enable`, 'POST', {
      version: source.payload.data?.version,
      expectedPermissionRevision: source.payload.data?.permissionRevision,
    });
    try {
      await openSourcePermission(page, spaceId, sourceName);
      let writes = 0;
      page.on('request', (request) => {
        if (
          request.method() !== 'GET' &&
          new URL(request.url()).pathname.startsWith('/v1/knowledge/')
        ) {
          writes += 1;
        }
      });
      const dialog = page.getByRole('dialog', { name: '权限配置' });
      await dialog.getByRole('button', { name: '关闭 Source 权限' }).click();
      const confirmation = page.getByRole('dialog', { name: '确认权限变更' });
      await confirmation.getByRole('button', { name: '取消' }).click();
      await capture('L1-B03-COL-004-UI02', page, async () => {
        expect(writes).toBe(0);
        await playwrightExpect(confirmation).toHaveCount(0);
        await playwrightExpect(dialog.getByText('权限版本')).toBeVisible();
        await dialog.getByRole('button', { name: '关闭', exact: true }).click();
        await playwrightExpect(dialog).toHaveCount(0);
      });
    } finally {
      await context.close();
      if (spaceId) await deleteSpace(spaceId);
    }
  });

  it('L1-B03-AUTH-002-UI01 hides management actions from a read-only collaborator', async () => {
    const { context, page } = await newPage(viewerCookie);
    const name = `Viewer hidden ${suffix}`;
    const space = await createSpace(name);
    const spaceId = space.payload.data?.id ?? '';
    const viewer = await seedTeamMember(viewerMemberId, 'Viewer hidden');
    await seedSpaceCollaborators({
      baseUrl: ownerApp.baseUrl,
      workspaceId,
      authToken: ownerToken,
      spaceId,
      entries: [{ subjectType: 'member', subjectId: viewer.memberId, permission: 'read' }],
    });
    const viewerList = await fetch(`${viewerApp.baseUrl}/v1/knowledge/spaces?limit=20`, {
      headers: apiHeaders({
        authToken: viewerToken,
        workspaceId,
      }),
    });
    if (!viewerList.ok) {
      throw new Error(
        `viewer space list failed: ${viewerList.status} ${await viewerList.text()}\n${viewerApp.output()}`,
      );
    }
    try {
      await page.goto(`${viewerApp.baseUrl}/dataset/list`, { waitUntil: 'networkidle' });
      await capture('L1-B03-AUTH-002-UI01', page, async () => {
        await playwrightExpect(page.getByText(name, { exact: true })).toBeVisible();
        await playwrightExpect(
          page.getByRole('button', { name: `${name} 的更多操作` }),
        ).toHaveCount(0);
      });
    } finally {
      await context.close();
      if (spaceId) await deleteSpace(spaceId);
    }
  });

  it('L1-B03-AUTH-004-UI01 keeps transfer out of the collaborator dialog and renders the owner', async () => {
    const { context, page } = await newPage(ownerCookie);
    const name = `Ownership UI ${suffix}`;
    const targetAccountId = `account_b03a_target_${suffix}`;
    const space = await createSpace(name);
    const spaceId = space.payload.data?.id ?? '';
    const target = await seedTeamMember(targetAccountId, `Target ${suffix}`);
    const targetMemberId = target.memberId;
    await seedSpaceCollaborators({
      baseUrl: ownerApp.baseUrl,
      workspaceId,
      authToken: ownerToken,
      spaceId,
      entries: [{ subjectType: 'member', subjectId: targetMemberId, permission: 'manage' }],
    });
    try {
      await page.goto(`${ownerApp.baseUrl}/dataset/list`, { waitUntil: 'networkidle' });
      await page.getByRole('button', { name: `${name} 的更多操作` }).click();
      await page.getByRole('menuitem', { name: '权限' }).click();
      const dialog = page.getByRole('dialog', { name: '管理协作者' });
      await playwrightExpect(dialog).toBeVisible();
      await playwrightExpect(dialog.getByRole('button', { name: '转移所有权' })).toHaveCount(0);
      await playwrightExpect(
        dialog.getByText('个人权限优先于部门与群组', { exact: true }),
      ).toHaveCount(0);
      const ownerRow = dialog.locator('.kb2-collaborator-owner');
      await playwrightExpect(ownerRow).toContainText('知识库所有者');
      await playwrightExpect(ownerRow.getByRole('button', { name: /移除/ })).toHaveCount(0);
      await playwrightExpect(dialog.getByText(`Target ${suffix}`, { exact: true })).toBeVisible();
      await capture('L1-B03-AUTH-004-UI01', page, async () => {
        await playwrightExpect(dialog).toBeVisible();
      });
    } finally {
      await context.close();
      if (spaceId) await deleteSpace(spaceId);
    }
  });
});
