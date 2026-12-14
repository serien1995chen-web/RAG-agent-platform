// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CollaboratorManagerDialog } from '../../src/product/collaborator-manager';
import { TeamManagementPage } from '../../src/product/team-management-page';
import type * as KnowledgeClientModule from '../../src/client/knowledge-client';
import type * as ProductApiModule from '../../src/product/api';
import type * as EmbedThemeModule from '../../src/product/embed-theme';
import type * as TeamApiModule from '../../src/product/team-api';
import type * as ProductUiModule from '../../src/product/ui';

const api = vi.hoisted(() => ({
  checkSpacePermission: vi.fn(),
  getAcl: vi.fn(),
  listCollaborators: vi.fn(),
  replaceCollaborators: vi.fn(),
}));
const teamApi = vi.hoisted(() => ({
  acceptTeamInvitation: vi.fn(),
  createDepartment: vi.fn(),
  createGroup: vi.fn(),
  deleteDepartment: vi.fn(),
  deleteGroup: vi.fn(),
  inviteTeamMember: vi.fn(),
  listDepartments: vi.fn(),
  listGroups: vi.fn(),
  listAllTeamMembers: vi.fn(),
  listTeamMembers: vi.fn(),
  listTeams: vi.fn(),
  moveDepartment: vi.fn(),
  rejectTeamInvitation: vi.fn(),
  removeTeamMember: vi.fn(),
  revokeTeamInvitation: vi.fn(),
  searchTeamPrincipals: vi.fn(),
  setDepartmentMembers: vi.fn(),
  setGroupMembers: vi.fn(),
  setMemberDepartments: vi.fn(),
  transferGroupOwnership: vi.fn(),
  transferTeamOwnership: vi.fn(),
  updateDepartment: vi.fn(),
  updateGroup: vi.fn(),
}));
const embedMock = vi.hoisted(() => ({
  requestEmbeddedTeamSwitch: vi.fn(),
}));
const sessionMock = vi.hoisted(() => ({
  ensureConsoleSession: vi.fn(),
  refreshConsoleSession: vi.fn(),
}));
const logoMock = vi.hoisted(() => ({
  compressDepartmentLogo: vi.fn(),
}));

vi.mock('../../src/product/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ProductApiModule>()),
  ...api,
}));
vi.mock('../../src/product/team-api', async (importOriginal) => ({
  ...(await importOriginal<typeof TeamApiModule>()),
  ...teamApi,
}));
vi.mock('../../src/client/knowledge-client', async (importOriginal) => ({
  ...(await importOriginal<typeof KnowledgeClientModule>()),
  ...sessionMock,
}));
vi.mock('../../src/product/department-logo', () => ({
  MAX_DEPARTMENT_LOGO_SOURCE_BYTES: 5 * 1024 * 1024,
  compressDepartmentLogo: logoMock.compressDepartmentLogo,
}));
vi.mock('../../src/product/embed-theme', async (importOriginal) => ({
  ...(await importOriginal<typeof EmbedThemeModule>()),
  ...embedMock,
}));
vi.mock('../../src/product/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof ProductUiModule>()),
  useProductToast: () => ({
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
  }),
}));

let root: Root | undefined;
let host: HTMLDivElement;

function button(text: string): HTMLButtonElement {
  const match = [...document.querySelectorAll('button')].find(
    (element) => element.textContent?.trim() === text,
  );
  if (!(match instanceof HTMLButtonElement)) throw new Error(`button not found: ${text}`);
  return match;
}

function tabButton(label: '成员' | '部门' | '群组'): HTMLButtonElement {
  const match = [...document.querySelectorAll('button')].find((element) =>
    element.textContent?.trim().startsWith(label),
  );
  if (!(match instanceof HTMLButtonElement)) throw new Error(`tab not found: ${label}`);
  return match;
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function render(element: ReactNode): Promise<void> {
  await act(async () => {
    root = createRoot(host);
    root.render(element);
  });
  await settle();
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent: () => false,
    }),
  });
  host = document.createElement('div');
  document.body.append(host);
  window.sessionStorage.clear();
  for (const mock of [
    ...Object.values(api),
    ...Object.values(teamApi),
    ...Object.values(embedMock),
    ...Object.values(sessionMock),
    ...Object.values(logoMock),
  ]) {
    mock.mockReset();
  }
  embedMock.requestEmbeddedTeamSwitch.mockResolvedValue(undefined);
  sessionMock.ensureConsoleSession.mockResolvedValue({
    workspaceId: 'team-a',
    memberId: 'member-owner',
    accountId: 'owner-account',
    accountName: 'Owner',
    scopes: ['knowledge:read', 'knowledge:manage'],
    isWorkspaceOwner: false,
    membershipStatus: 'active',
    expiresIn: 3600,
  });
  sessionMock.refreshConsoleSession.mockResolvedValue({
    workspaceId: 'team-a',
    memberId: 'member-owner',
    accountId: 'owner-account',
    accountName: 'Owner',
    scopes: ['knowledge:read', 'knowledge:manage'],
    isWorkspaceOwner: false,
    membershipStatus: 'active',
    expiresIn: 3600,
  });
  teamApi.listAllTeamMembers.mockResolvedValue([
    {
      memberId: 'member-owner',
      accountId: 'owner',
      name: 'Owner',
      status: 'active',
      role: 'owner',
      departmentIds: [],
      groupIds: [],
      joinedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      version: 1,
    },
  ]);
  teamApi.listDepartments.mockResolvedValue({ items: [] });
  teamApi.listGroups.mockResolvedValue({ items: [] });
});

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount());
    root = undefined;
  }
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('collaborator collaborator dialog', () => {
  beforeEach(() => {
    api.getAcl.mockResolvedValue({
      permissionState: 'independent',
      inheritMode: 'override',
      permissionRevision: 4,
      snapshotVersion: 2,
      entries: [
        {
          principalType: 'member',
          principalId: 'member-editor',
          permission: 'read',
        },
      ],
    });
    api.checkSpacePermission.mockResolvedValue({
      allowed: true,
      permission: 'owner',
      isOwner: true,
      isTeamOwner: true,
      permissionRevision: 4,
      source: { kind: 'resource-owner' },
    });
    api.listCollaborators.mockResolvedValue({
      items: [
        {
          subjectType: 'member',
          subjectId: 'member-editor',
          name: 'Editor',
          permission: 'read',
        },
      ],
    });
    teamApi.listTeams.mockResolvedValue({
      items: [
        {
          teamId: 'team-a',
          name: 'Team A',
          ownerMemberId: 'member-owner',
          memberId: 'member-owner',
          status: 'active',
          version: 1,
          updatedAt: new Date().toISOString(),
        },
      ],
      invitations: [],
    });
    teamApi.searchTeamPrincipals.mockResolvedValue({ items: [] });
  });

  it('discards a cancelled draft without calling the bulk endpoint', async () => {
    await render(
      <CollaboratorManagerDialog
        target={{ kind: 'space', id: 'space-a', name: 'Space A', version: 3 }}
        space={
          {
            id: 'space-a',
            name: 'Space A',
            workspaceId: 'team-a',
            ownershipMemberId: 'member-owner',
            version: 3,
            effectivePermission: 'owner',
          } as never
        }
        onClose={vi.fn()}
        onChanged={vi.fn()}
      />,
    );
    expect(button('确认').disabled).toBe(true);
    await act(async () => button('取消').click());
    expect(api.replaceCollaborators).not.toHaveBeenCalled();
  });

  it('submits staged permission changes once with the observed revision', async () => {
    api.replaceCollaborators.mockResolvedValue({
      items: [
        {
          subjectType: 'member',
          subjectId: 'member-editor',
          name: 'Editor',
          permission: 'write',
        },
      ],
      permissionRevision: 5,
    });
    await render(
      <CollaboratorManagerDialog
        target={{ kind: 'space', id: 'space-a', name: 'Space A', version: 3 }}
        space={
          {
            id: 'space-a',
            name: 'Space A',
            workspaceId: 'team-a',
            ownershipMemberId: 'member-owner',
            version: 3,
            effectivePermission: 'owner',
          } as never
        }
        onClose={vi.fn()}
        onChanged={vi.fn()}
      />,
    );

    const trigger = document.querySelector('.kb2-role-trigger');
    if (!(trigger instanceof HTMLButtonElement)) throw new Error('permission trigger missing');
    await act(async () => trigger.click());
    await settle();
    const write = [...document.querySelectorAll('[role="menuitem"]')].find((element) =>
      element.textContent?.includes('写权限'),
    );
    if (!(write instanceof HTMLElement)) throw new Error('write role missing');
    await act(async () => write.click());
    await settle();
    expect(button('确认').disabled).toBe(false);
    await act(async () => button('确认').click());
    await settle();

    expect(api.replaceCollaborators).toHaveBeenCalledOnce();
    expect(api.replaceCollaborators).toHaveBeenCalledWith(
      'space-a',
      [
        {
          subjectType: 'member',
          subjectId: 'member-editor',
          permission: 'write',
        },
      ],
      4,
    );
  });

  it('shows the real current user as a protected row when they are not a collaborator', async () => {
    sessionMock.ensureConsoleSession.mockResolvedValue({
      workspaceId: 'team-a',
      memberId: 'member-editor',
      accountId: 'editor-account',
      accountName: 'Editor',
      scopes: ['knowledge:read', 'knowledge:manage'],
      isWorkspaceOwner: false,
      membershipStatus: 'active',
      expiresIn: 3600,
    });
    api.checkSpacePermission.mockResolvedValue({
      allowed: true,
      permission: 'manage',
      isOwner: false,
      isTeamOwner: true,
      permissionRevision: 4,
      source: { kind: 'team-owner' },
    });
    api.listCollaborators.mockResolvedValue({ items: [] });
    teamApi.listAllTeamMembers.mockResolvedValue([
      {
        memberId: 'member-owner',
        accountId: 'owner-account',
        name: 'Owner',
        status: 'active',
        role: 'owner',
        departmentIds: [],
        groupIds: [],
        joinedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        version: 1,
      },
      {
        memberId: 'member-editor',
        accountId: 'editor-account',
        name: 'Editor',
        status: 'active',
        role: 'member',
        departmentIds: [],
        groupIds: [],
        joinedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        version: 1,
      },
    ]);
    await render(
      <CollaboratorManagerDialog
        target={{ kind: 'space', id: 'space-a', name: 'Space A', version: 3 }}
        space={
          {
            id: 'space-a',
            name: 'Space A',
            workspaceId: 'team-a',
            ownershipMemberId: 'member-owner',
            version: 3,
            effectivePermission: 'manage',
          } as never
        }
        onClose={vi.fn()}
        onChanged={vi.fn()}
      />,
    );
    expect(document.body.textContent).toContain('当前用户');
    expect(document.body.textContent).toContain('受保护');
    expect(button('确认').disabled).toBe(true);
  });

  it('renders the owner as a normal card without ownership transfer controls', async () => {
    teamApi.listAllTeamMembers.mockResolvedValue([
      {
        memberId: 'member-owner',
        accountId: 'owner-account',
        name: 'Owner',
        avatarUrl: 'data:image/png;base64,owner-avatar',
        status: 'active',
        role: 'owner',
        departmentIds: [],
        groupIds: [],
        joinedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        version: 1,
      },
    ]);
    teamApi.listDepartments.mockResolvedValue({ items: [] });
    teamApi.listGroups.mockResolvedValue({ items: [] });
    api.listCollaborators.mockResolvedValue({ items: [] });
    await render(
      <CollaboratorManagerDialog
        target={{ kind: 'space', id: 'space-a', name: 'Space A', version: 3 }}
        space={
          {
            id: 'space-a',
            name: 'Space A',
            workspaceId: 'team-a',
            ownershipMemberId: 'member-owner',
            version: 3,
            effectivePermission: 'owner',
          } as never
        }
        onClose={vi.fn()}
        onChanged={vi.fn()}
      />,
    );

    expect(document.querySelector('.kb2-collaborator-owner')?.textContent).toContain(
      '知识库所有者',
    );
    expect(
      document.querySelector(
        '.kb2-collaborator-owner img[src="data:image/png;base64,owner-avatar"]',
      ),
    ).not.toBeNull();
    expect(document.body.textContent).not.toContain('转移所有权');
    expect(document.body.textContent).not.toContain('个人权限优先于部门与群组');
  });
});

describe('team management collaboration surfaces', () => {
  it('keeps team actions on the member toolbar and opens a department browser', async () => {
    teamApi.listTeams.mockResolvedValue({
      items: [
        {
          teamId: 'team-a',
          name: 'Team A',
          ownerMemberId: 'member-owner',
          memberId: 'member-owner',
          status: 'active',
          version: 1,
          updatedAt: new Date().toISOString(),
        },
      ],
      invitations: [],
    });
    teamApi.listDepartments.mockResolvedValue({
      items: [
        {
          departmentId: 'dept-engineering',
          parentDepartmentId: null,
          path: [],
          name: 'Engineering',
          description: 'Product engineering',
          memberCount: 1,
          childCount: 0,
          version: 1,
        },
      ],
    });
    teamApi.listAllTeamMembers.mockResolvedValue([
      {
        memberId: 'member-owner',
        accountId: 'owner',
        name: 'Owner',
        status: 'active',
        role: 'owner',
        departmentIds: ['dept-engineering'],
        groupIds: [],
        joinedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        version: 1,
      },
    ]);
    await render(<TeamManagementPage />);
    await settle();

    const toolbar = document.querySelector('.kb2-team-toolbar__actions');
    if (!(toolbar instanceof HTMLElement)) throw new Error('team toolbar missing');
    expect(toolbar.textContent).toContain('转让团队');
    expect(toolbar.textContent).toContain('邀请成员');

    await act(async () => tabButton('部门').click());
    await settle();
    expect(document.body.textContent).not.toContain('转让团队');
    expect(document.body.textContent).not.toContain('邀请成员');
    expect(document.querySelector('.kb2-team-path')?.textContent).toContain('Team A');
    expect(document.body.textContent).not.toContain('团队根部门');
    expect(document.querySelector('.kb2-department-side')).toBeNull();

    const engineeringActions = document.querySelector(
      'button[aria-label="Engineering 的更多操作"]',
    );
    if (!(engineeringActions instanceof HTMLButtonElement)) {
      throw new Error('department actions button missing');
    }
    await act(async () =>
      engineeringActions.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })),
    );
    await settle();
    const menuLabels = [...document.querySelectorAll('[role="menuitem"]')].map((element) =>
      element.textContent?.trim(),
    );
    expect(menuLabels).toEqual(expect.arrayContaining(['编辑信息', '移动', '删除']));

    const engineering = document.querySelector('.kb2-team-entity--link');
    if (!(engineering instanceof HTMLButtonElement)) throw new Error('department link missing');
    await act(async () => engineering.click());
    await settle();
    expect(document.querySelector('.kb2-department-side')).not.toBeNull();
    expect(document.querySelector('.kb2-department-side')?.textContent).toContain('创建子部门');
    expect(document.querySelector('.kb2-department-side')?.textContent).toContain('管理成员');
    expect(document.querySelector('.kb2-department-side')?.textContent).toContain('移动部门');
    expect(document.querySelector('.kb2-team-path')?.textContent).toContain('Engineering');
  });

  it('saves root department membership through the real department endpoint', async () => {
    teamApi.listTeams.mockResolvedValue({
      items: [
        {
          teamId: 'team-a',
          name: 'Team A',
          ownerMemberId: 'member-owner',
          memberId: 'member-owner',
          status: 'active',
          version: 1,
          updatedAt: new Date().toISOString(),
        },
      ],
      invitations: [],
    });
    teamApi.listAllTeamMembers.mockResolvedValue([
      {
        memberId: 'member-owner',
        accountId: 'owner',
        name: 'Owner',
        status: 'active',
        role: 'owner',
        departmentIds: ['root'],
        groupIds: [],
        joinedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        version: 1,
      },
      {
        memberId: 'member-editor',
        accountId: 'editor',
        name: 'Editor',
        status: 'active',
        role: 'member',
        departmentIds: [],
        groupIds: [],
        joinedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        version: 1,
      },
    ]);
    teamApi.setDepartmentMembers.mockResolvedValue(undefined);
    await render(<TeamManagementPage />);
    await settle();
    await act(async () => tabButton('部门').click());
    await settle();
    await act(async () => button('管理成员').click());
    await settle();

    const editor = document.querySelector('input[aria-label="选择 Editor"]');
    if (!(editor instanceof HTMLInputElement)) throw new Error('root editor input missing');
    expect(editor.checked).toBe(false);
    await act(async () => editor.click());
    await settle();
    const save = button('保存');
    expect(save.disabled).toBe(false);
    await act(async () => save.click());
    await settle();

    expect(teamApi.setDepartmentMembers).toHaveBeenCalledOnce();
    expect(teamApi.setDepartmentMembers).toHaveBeenCalledWith(
      'team-a',
      'root',
      expect.arrayContaining(['member-owner', 'member-editor']),
    );
  });

  it('keeps the group owner protected in the member manager', async () => {
    teamApi.listTeams.mockResolvedValue({
      items: [
        {
          teamId: 'team-a',
          name: 'Team A',
          ownerMemberId: 'member-owner',
          memberId: 'member-owner',
          status: 'active',
          version: 1,
          updatedAt: new Date().toISOString(),
        },
      ],
      invitations: [],
    });
    teamApi.listGroups.mockResolvedValue({
      items: [
        {
          groupId: 'group-a',
          name: 'Reviewers',
          ownerMemberId: 'member-owner',
          members: [{ memberId: 'member-owner', name: 'Owner', role: 'owner' }],
          version: 2,
          updatedAt: new Date().toISOString(),
        },
      ],
    });
    teamApi.setGroupMembers.mockResolvedValue(undefined);
    await render(<TeamManagementPage />);
    await settle();
    await act(async () => tabButton('群组').click());
    await settle();
    const more = document.querySelector('button[aria-label="Reviewers 的更多操作"]');
    if (!(more instanceof HTMLButtonElement)) throw new Error('group actions missing');
    await act(async () => more.click());
    await settle();
    const manage = [...document.querySelectorAll('[role="menuitem"]')].find(
      (element) => element.textContent?.trim() === '管理成员',
    );
    if (!(manage instanceof HTMLButtonElement)) throw new Error('manage menu missing');
    await act(async () => manage.click());
    await settle();

    const owner = document.querySelector('input[aria-label="选择 Owner"]');
    if (!(owner instanceof HTMLInputElement)) throw new Error('group owner input missing');
    expect(owner.disabled).toBe(true);
    expect(owner.checked).toBe(true);
    expect(document.querySelector('button[aria-label="移除 Owner"]')).toBeNull();
    expect(document.body.textContent).toContain('所有者');
  });

  it('keeps the full member roster for group dialogs after member search', async () => {
    teamApi.listTeams.mockResolvedValue({
      items: [
        {
          teamId: 'team-a',
          name: 'Team A',
          ownerMemberId: 'member-owner',
          memberId: 'member-owner',
          status: 'active',
          version: 1,
          updatedAt: new Date().toISOString(),
        },
      ],
      invitations: [],
    });
    teamApi.listDepartments.mockResolvedValue({ items: [] });
    teamApi.listGroups.mockResolvedValue({
      items: [
        {
          groupId: 'group-a',
          name: 'Research',
          ownerMemberId: 'member-owner',
          members: [
            {
              memberId: 'member-owner',
              name: 'Owner',
              role: 'owner',
            },
          ],
          version: 1,
          updatedAt: new Date().toISOString(),
        },
      ],
    });
    teamApi.listAllTeamMembers.mockResolvedValue([
      {
        memberId: 'member-owner',
        accountId: 'owner',
        name: 'Owner',
        status: 'active',
        role: 'owner',
        departmentIds: [],
        groupIds: [],
        joinedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        version: 1,
      },
      {
        memberId: 'member-editor',
        accountId: 'editor',
        name: 'Editor',
        status: 'active',
        role: 'member',
        departmentIds: [],
        groupIds: [],
        joinedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        version: 1,
      },
    ]);
    await render(<TeamManagementPage />);
    await settle();
    expect(document.body.textContent).toContain('共 2 名成员');
    const search = document.querySelector(
      'input[aria-label="搜索当前团队内容"]',
    ) as HTMLInputElement | null;
    if (!search) throw new Error('team search missing');
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(search, 'owner');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 320));
    });
    await settle();
    expect(document.body.textContent).toContain('Owner');
    expect(document.body.textContent).not.toContain('Editor');
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(search, '');
      search.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 320));
    });
    await settle();

    const groupTab = [...document.querySelectorAll('button')].find((element) =>
      element.textContent?.trim().startsWith('群组'),
    );
    if (!(groupTab instanceof HTMLButtonElement)) throw new Error('group tab missing');
    await act(async () => groupTab.click());
    await settle();
    expect(document.body.textContent).toContain('Research');
    expect(document.body.textContent).toContain('Owner');
    const groupActions = document.querySelector('button[aria-label="Research 的更多操作"]');
    if (!(groupActions instanceof HTMLButtonElement)) {
      throw new Error('group actions button missing');
    }
    await act(async () => groupActions.click());
    await settle();
    const manageMembers = [...document.querySelectorAll('[role="menuitem"]')].find(
      (element) => element.textContent?.trim() === '管理成员',
    );
    if (!(manageMembers instanceof HTMLButtonElement)) {
      throw new Error('manage group members menu item missing');
    }
    await act(async () => manageMembers.click());
    await settle();
    expect(document.body.textContent).toContain('Editor');
    expect(document.body.textContent).toContain('已选：1');
    expect(document.querySelector('.kb2-member-manager')).not.toBeNull();
    const owner = document.querySelector('input[aria-label="选择 Owner"]');
    const editor = document.querySelector('input[aria-label="选择 Editor"]');
    if (!(owner instanceof HTMLInputElement) || !(editor instanceof HTMLInputElement)) {
      throw new Error('group member inputs missing');
    }
    expect(owner.disabled).toBe(true);
    await act(async () => editor.click());
    await settle();
    await act(async () => button('保存').click());
    await settle();
    expect(teamApi.setGroupMembers).toHaveBeenCalledWith(
      'team-a',
      'group-a',
      expect.arrayContaining([
        { memberId: 'member-owner', role: 'owner' },
        { memberId: 'member-editor', role: 'member' },
      ]),
      1,
    );
  });

  it('searches all teams and requests a host-issued switch', async () => {
    teamApi.listTeams.mockResolvedValue({
      items: [
        {
          teamId: 'team-a',
          name: 'Research team',
          ownerMemberId: 'member-owner',
          memberId: 'member-owner',
          status: 'active',
          version: 1,
          updatedAt: new Date().toISOString(),
        },
        {
          teamId: 'team-b',
          name: 'Operations team',
          ownerMemberId: 'member-b-owner',
          memberId: 'member-b-user',
          status: 'active',
          version: 1,
          updatedAt: new Date().toISOString(),
        },
      ],
      invitations: [],
    });
    await render(<TeamManagementPage />);
    await settle();
    const trigger = document.querySelector('button[aria-label="搜索或切换团队"]');
    if (!(trigger instanceof HTMLButtonElement)) throw new Error('team picker missing');
    await act(async () => trigger.click());
    await settle();
    const teamSearch = document.querySelector(
      'input[aria-label="搜索团队"]',
    ) as HTMLInputElement | null;
    if (!teamSearch) throw new Error('team search missing');
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(teamSearch, 'Operations');
      teamSearch.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle();
    const option = [...document.querySelectorAll('[role="menuitem"]')].find((element) =>
      element.textContent?.includes('Operations team'),
    );
    if (!(option instanceof HTMLButtonElement)) throw new Error('team option missing');
    await act(async () => option.click());
    await settle();
    expect(embedMock.requestEmbeddedTeamSwitch).toHaveBeenCalledWith('team-b');
  });

  it('searches the active roster and confirms team transfer in two steps', async () => {
    teamApi.listTeams.mockResolvedValue({
      items: [
        {
          teamId: 'team-a',
          name: 'Team A',
          ownerMemberId: 'member-owner',
          memberId: 'member-owner',
          status: 'active',
          version: 3,
          updatedAt: new Date().toISOString(),
        },
      ],
      invitations: [],
    });
    teamApi.listAllTeamMembers.mockResolvedValue([
      {
        memberId: 'member-owner',
        accountId: 'owner-account',
        name: 'Owner',
        status: 'active',
        role: 'owner',
        departmentIds: [],
        groupIds: [],
        joinedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        version: 1,
      },
      {
        memberId: 'member-editor',
        accountId: 'editor-account',
        name: 'Editor',
        status: 'active',
        role: 'member',
        departmentIds: [],
        groupIds: [],
        joinedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        version: 1,
      },
    ]);
    teamApi.transferTeamOwnership.mockResolvedValue({});
    await render(<TeamManagementPage />);
    await settle();
    await act(async () => button('转让团队').click());
    await settle();

    expect(document.body.textContent).toContain('目标所有者');
    expect(document.body.textContent).toContain('Team A');
    const search = document.querySelector(
      'input[aria-label="搜索目标所有者"]',
    ) as HTMLInputElement | null;
    if (!search) throw new Error('transfer owner search missing');
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(search, 'Edit');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle();
    const editor = [...document.querySelectorAll('[role="option"]')].find((element) =>
      element.textContent?.includes('Editor'),
    );
    if (!(editor instanceof HTMLButtonElement)) throw new Error('editor option missing');
    await act(async () => editor.click());
    await settle();

    await act(async () => button('确认').click());
    await settle();
    expect(teamApi.transferTeamOwnership).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('确认转让团队所有权');
    await act(async () => button('确认转让').click());
    await settle();
    expect(teamApi.transferTeamOwnership).toHaveBeenCalledWith('team-a', 'member-editor', 3);
  });

  it('creates a department with a compressed logo and aligned form fields', async () => {
    teamApi.listTeams.mockResolvedValue({
      items: [
        {
          teamId: 'team-a',
          name: 'Team A',
          ownerMemberId: 'member-owner',
          memberId: 'member-owner',
          status: 'active',
          version: 1,
          updatedAt: new Date().toISOString(),
        },
      ],
      invitations: [],
    });
    teamApi.createDepartment.mockResolvedValue({});
    logoMock.compressDepartmentLogo.mockResolvedValue('data:image/webp;base64,compressed-logo');
    await render(<TeamManagementPage />);
    await settle();
    await act(async () => tabButton('部门').click());
    await settle();
    await act(async () => button('创建部门').click());
    await settle();

    const labels = [...document.querySelectorAll('.kb2-team-form .kb2-field__label')].map(
      (element) => element.textContent,
    );
    expect(labels).toEqual(expect.arrayContaining(['部门 Logo', '部门名称', '部门描述']));
    const fileInput = document.querySelector(
      'input[aria-label="选择部门 Logo 文件"]',
    ) as HTMLInputElement | null;
    if (!fileInput) throw new Error('department logo input missing');
    const file = new File(['logo'], 'logo.png', { type: 'image/png' });
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] });
    await act(async () => fileInput.dispatchEvent(new Event('change', { bubbles: true })));
    await settle();
    expect(logoMock.compressDepartmentLogo).toHaveBeenCalledWith(file);
    expect(document.querySelector('img[alt="部门 Logo 预览"]')).not.toBeNull();

    const name = document.querySelector('.kb2-team-form input.kb2-input');
    const description = document.querySelector('.kb2-team-form textarea');
    if (!(name instanceof HTMLInputElement) || !(description instanceof HTMLTextAreaElement)) {
      throw new Error('department form controls missing');
    }
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(name, '研发部');
      name.dispatchEvent(new Event('input', { bubbles: true }));
      const textareaSetter = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        'value',
      )?.set;
      textareaSetter?.call(description, '负责平台研发');
      description.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle();
    expect(button('确认').disabled).toBe(false);
    await act(async () => button('确认').click());
    await settle();
    expect(teamApi.createDepartment).toHaveBeenCalledWith('team-a', {
      name: '研发部',
      description: '负责平台研发',
      parentDepartmentId: null,
      avatarUrl: 'data:image/webp;base64,compressed-logo',
    });
  });

  it('uses the confirm label for group creation', async () => {
    teamApi.listTeams.mockResolvedValue({
      items: [
        {
          teamId: 'team-a',
          name: 'Team A',
          ownerMemberId: 'member-owner',
          memberId: 'member-owner',
          status: 'active',
          version: 1,
          updatedAt: new Date().toISOString(),
        },
      ],
      invitations: [],
    });
    await render(<TeamManagementPage />);
    await settle();
    await act(async () => tabButton('群组').click());
    await settle();
    await act(async () => button('创建群组').click());
    await settle();
    expect(document.body.textContent).toContain('群组名称');
    expect(button('确认').disabled).toBe(true);
    expect(
      [...document.querySelectorAll('button')].some(
        (element) => element.textContent?.trim() === '保存',
      ),
    ).toBe(false);
  });

  it('does not pretend a pending invitation is an accessible team', async () => {
    teamApi.listTeams.mockResolvedValue({
      items: [],
      invitations: [
        {
          invitationId: 'invite-a',
          teamId: 'team-pending',
          teamName: 'Pending team',
          invitedName: 'Invitee',
          expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        },
      ],
    });
    await render(<TeamManagementPage />);
    expect(document.body.textContent).toContain('Pending team');
    expect(document.body.textContent).toContain('请从 DSH 团队管理的该待邀请入口处理');
    expect(
      [...document.querySelectorAll('button')].some(
        (element) => element.textContent?.trim() === '查看团队',
      ),
    ).toBe(false);
  });

  it('accepts the invitation opened by the Host', async () => {
    teamApi.listTeams.mockResolvedValue({
      items: [],
      invitations: [
        {
          invitationId: 'invite-a',
          teamId: 'team-pending',
          teamName: 'Pending team',
          invitedName: 'Invitee',
          expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        },
      ],
    });
    teamApi.acceptTeamInvitation.mockResolvedValue({});
    await render(<TeamManagementPage initialTeamId="team-pending" invitationId="invite-a" />);
    await settle();
    const accept = [...document.querySelectorAll('button')].find(
      (element) => element.textContent?.trim() === '加入团队',
    );
    if (!(accept instanceof HTMLButtonElement)) throw new Error('accept button missing');
    await act(async () => accept.click());
    await settle();
    expect(teamApi.acceptTeamInvitation).toHaveBeenCalledWith(
      'team-pending',
      'invite-a',
      undefined,
    );
    expect(sessionMock.refreshConsoleSession).toHaveBeenCalledOnce();
  });
});
