'use client';

import {
  AddIcon,
  ChevronRightIcon,
  CopyIcon,
  DeleteIcon,
  EditIcon,
  ExternalLinkIcon,
  HamburgerIcon,
  RepeatIcon,
  SearchIcon,
  SettingsIcon,
} from '@chakra-ui/icons';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { refreshConsoleSession } from '../client/knowledge-client';
import { MAX_DEPARTMENT_LOGO_SOURCE_BYTES, compressDepartmentLogo } from './department-logo';
import { requestEmbeddedTeamSwitch } from './embed-theme';
import {
  acceptTeamInvitation,
  createDepartment,
  createGroup,
  deleteDepartment,
  deleteGroup,
  inviteTeamMember,
  listDepartments,
  listGroups,
  listAllTeamMembers,
  listTeams,
  moveDepartment,
  rejectTeamInvitation,
  removeTeamMember,
  revokeTeamInvitation,
  setMemberDepartments,
  transferGroupOwnership,
  transferTeamOwnership,
  updateDepartment,
  updateGroup,
} from './team-api';
import { TeamMemberPickerDialog } from './team-member-picker';
import {
  ROOT_DEPARTMENT_ID,
  departmentTrail,
  directDepartmentMembers,
  validDepartmentParentIds,
  visibleDepartmentRows,
} from './team-state';
import type { TeamDepartment, TeamGroup, TeamListResult, TeamMember, TeamSummary } from './types';
import {
  ProductButton,
  ProductEmpty,
  ProductError,
  ProductField,
  ProductIconButton,
  ProductInput,
  ProductMenu,
  ProductMenuItem,
  ProductModal,
  ProductSelect,
  ProductSkeleton,
  ProductTextarea,
  StatusTag,
  WarningIcon,
  useProductToast,
} from './ui';

type Tab = 'member' | 'department' | 'group';
const TEAM_UI_STATE_KEY = 'kb2-team-ui-state';

type DialogState =
  | { kind: null }
  | { kind: 'invite' }
  | { kind: 'member-departments'; item: TeamMember }
  | { kind: 'department'; item?: TeamDepartment; parentDepartmentId?: string }
  | { kind: 'department-move'; item: TeamDepartment }
  | { kind: 'department-members'; departmentId: string; name: string }
  | { kind: 'group'; item?: TeamGroup }
  | { kind: 'group-members'; item: TeamGroup }
  | { kind: 'transfer-team' }
  | { kind: 'transfer-group'; item: TeamGroup };

interface ConfirmState {
  title: string;
  description: string;
  confirmLabel: string;
  action: () => Promise<void>;
}

interface InvitationResult {
  link: string;
  name: string;
  expiresAt: string;
}

function invitationLink(teamId: string, invitationId: string, token: string) {
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  return `${origin}/team?teamId=${encodeURIComponent(teamId)}&invitationId=${encodeURIComponent(invitationId)}&invitationToken=${encodeURIComponent(token)}`;
}

function statusTone(status: TeamMember['status']) {
  return status === 'active' ? 'success' : status === 'pending' ? 'warning' : 'neutral';
}

function statusLabel(status: TeamMember['status']) {
  return status === 'active' ? '正常' : status === 'pending' ? '待邀请' : '已离开';
}

function restoredTeamUiState(): { tab: Tab; keyword: string; status: string } {
  if (typeof window === 'undefined') return { tab: 'member', keyword: '', status: '' };
  try {
    const parsed = JSON.parse(window.sessionStorage.getItem(TEAM_UI_STATE_KEY) ?? '{}') as {
      tab?: unknown;
      keyword?: unknown;
      status?: unknown;
    };
    return {
      tab: parsed.tab === 'department' || parsed.tab === 'group' ? parsed.tab : 'member',
      keyword: typeof parsed.keyword === 'string' ? parsed.keyword : '',
      status: typeof parsed.status === 'string' ? parsed.status : '',
    };
  } catch {
    return { tab: 'member', keyword: '', status: '' };
  }
}

export function TeamManagementPage(props: {
  initialTeamId?: string;
  invitationId?: string;
  invitationToken?: string;
}) {
  const toast = useProductToast();
  const [teams, setTeams] = useState<TeamListResult | null>(null);
  const [teamId, setTeamId] = useState(props.initialTeamId ?? '');
  const [tab, setTab] = useState<Tab>('member');
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [allMembers, setAllMembers] = useState<TeamMember[]>([]);
  const [departments, setDepartments] = useState<TeamDepartment[]>([]);
  const [allDepartments, setAllDepartments] = useState<TeamDepartment[]>([]);
  const [departmentMembers, setDepartmentMembers] = useState<TeamMember[]>([]);
  const [currentDepartmentId, setCurrentDepartmentId] = useState<string | null>(null);
  const [groups, setGroups] = useState<TeamGroup[]>([]);
  const [allGroups, setAllGroups] = useState<TeamGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [keyword, setKeyword] = useState('');
  const [debouncedKeyword, setDebouncedKeyword] = useState('');
  const [status, setStatus] = useState('');
  const [restoredUi, setRestoredUi] = useState(false);
  const [switchingTeam, setSwitchingTeam] = useState(false);
  const [teamSwitchError, setTeamSwitchError] = useState<unknown>(null);
  const [refreshRevision, setRefreshRevision] = useState(0);
  const [dialog, setDialog] = useState<DialogState>({ kind: null });
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [invitationResult, setInvitationResult] = useState<InvitationResult | null>(null);
  const requestSequence = useRef(0);

  const selectedTeam = teams?.items.find((team) => team.teamId === teamId);
  const isOwner = selectedTeam ? selectedTeam.ownerMemberId === selectedTeam.memberId : false;
  const currentDepartment =
    allDepartments.find((department) => department.departmentId === currentDepartmentId) ?? null;
  const currentDepartmentTrail = departmentTrail(allDepartments, currentDepartmentId);

  const loadTeams = async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await listTeams();
      setTeams(next);
      setTeamId((current) => {
        if (current && next.items.some((team) => team.teamId === current)) return current;
        return (
          next.items.find((team) => team.teamId === props.initialTeamId)?.teamId ??
          next.items[0]?.teamId ??
          ''
        );
      });
    } catch (cause) {
      setError(cause);
    } finally {
      setLoading(false);
    }
  };

  const loadAll = async (targetTeamId: string) => {
    const sequence = ++requestSequence.current;
    setRefreshing(true);
    setError(null);
    try {
      const [memberPage, departmentPage, groupPage] = await Promise.all([
        listAllTeamMembers(targetTeamId, ''),
        listDepartments(targetTeamId),
        listGroups(targetTeamId),
      ]);
      setAllMembers(memberPage);
      setAllDepartments(departmentPage.items);
      setAllGroups(groupPage.items);
      setCurrentDepartmentId((current) =>
        current && departmentPage.items.some((department) => department.departmentId === current)
          ? current
          : null,
      );
      if (sequence !== requestSequence.current) return;
      setMembers(memberPage);
      setDepartments(departmentPage.items);
      setGroups(groupPage.items);
    } catch (cause) {
      if (sequence === requestSequence.current) setError(cause);
    } finally {
      if (sequence === requestSequence.current) setRefreshing(false);
    }
  };

  useEffect(() => {
    void loadTeams();
    // The account identity is stable for this page instance.
  }, []);

  useEffect(() => {
    if (!teamId) return;
    void loadAll(teamId);
  }, [teamId]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedKeyword(keyword.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [keyword]);

  useEffect(() => {
    const restored = restoredTeamUiState();
    setTab(restored.tab);
    setKeyword(restored.keyword);
    setDebouncedKeyword(restored.keyword.trim());
    setStatus(restored.status);
    setRestoredUi(true);
  }, []);

  useEffect(() => {
    if (!restoredUi) return;
    try {
      window.sessionStorage.setItem(TEAM_UI_STATE_KEY, JSON.stringify({ tab, keyword, status }));
    } catch {
      // The page remains usable when browser storage is unavailable.
    }
  }, [keyword, restoredUi, status, tab]);

  useEffect(() => {
    if (!teamId) return;
    const normalized = debouncedKeyword.toLocaleLowerCase('zh-CN');
    const departmentNameById = new Map(
      allDepartments.map((department) => [department.departmentId, department.name]),
    );
    const matchingMembers = allMembers.filter((member) => {
      if (status && member.status !== status) return false;
      if (!normalized) return true;
      return [
        member.name,
        member.accountId,
        member.contact ?? '',
        ...member.departmentIds.map((id) => departmentNameById.get(id) ?? ''),
        formatTeamDate(member.joinedAt),
        formatTeamDate(member.updatedAt),
      ].some((value) => value.toLocaleLowerCase('zh-CN').includes(normalized));
    });
    const matchingPending = pendingMemberRows(teamId, teams?.invitations ?? []).filter(
      (member) =>
        (!status || member.status === status) &&
        (!normalized ||
          member.name.toLocaleLowerCase('zh-CN').includes(normalized) ||
          formatTeamDate(member.expiresAt ?? '').includes(normalized)),
    );
    setMembers([...matchingMembers, ...matchingPending]);
    setDepartments(visibleDepartmentRows(allDepartments, currentDepartmentId, debouncedKeyword));
    setDepartmentMembers(
      directDepartmentMembers(allMembers, currentDepartmentId ?? ROOT_DEPARTMENT_ID).filter(
        (member) =>
          !normalized ||
          [
            member.name,
            member.accountId,
            member.contact ?? '',
            formatTeamDate(member.joinedAt),
            formatTeamDate(member.updatedAt),
          ].some((value) => value.toLocaleLowerCase('zh-CN').includes(normalized)),
      ),
    );
    setGroups(
      allGroups.filter(
        (group) => !normalized || group.name.toLocaleLowerCase('zh-CN').includes(normalized),
      ),
    );
    setRefreshing(false);
  }, [
    allDepartments,
    allGroups,
    allMembers,
    currentDepartmentId,
    debouncedKeyword,
    refreshRevision,
    status,
    tab,
    teamId,
    teams?.invitations,
  ]);

  const switchTeam = async (nextTeamId: string) => {
    if (!nextTeamId || nextTeamId === teamId || switchingTeam) return;
    setSwitchingTeam(true);
    setTeamSwitchError(null);
    setCurrentDepartmentId(null);
    try {
      await requestEmbeddedTeamSwitch(nextTeamId);
    } catch (cause) {
      setTeamSwitchError(cause);
      setSwitchingTeam(false);
    }
  };

  const run = async (operation: () => Promise<unknown>, success: string) => {
    setError(null);
    try {
      await operation();
      toast.success(success);
      await loadAll(teamId);
      setRefreshRevision((value) => value + 1);
    } catch (cause) {
      setError(cause);
      throw cause;
    }
  };

  const requestConfirm = (next: ConfirmState) => setConfirm(next);

  const confirmAction = async () => {
    if (!confirm) return;
    setConfirmBusy(true);
    try {
      await confirm.action();
      setConfirm(null);
    } catch {
      // The page-level error retains the row and the confirmation stays open.
    } finally {
      setConfirmBusy(false);
    }
  };

  const acceptInvite = async () => {
    if (!props.invitationId || !props.initialTeamId) return;
    setInviteBusy(true);
    try {
      await acceptTeamInvitation(props.initialTeamId, props.invitationId, props.invitationToken);
      await refreshConsoleSession();
      toast.success('已加入团队');
      window.history.replaceState(
        {},
        '',
        `/team?teamId=${encodeURIComponent(props.initialTeamId)}`,
      );
      setTeamId(props.initialTeamId);
      await loadTeams();
    } catch (cause) {
      setError(cause);
    } finally {
      setInviteBusy(false);
    }
  };

  const rejectInvite = async () => {
    if (!props.invitationId || !props.initialTeamId) return;
    setInviteBusy(true);
    try {
      await rejectTeamInvitation(props.initialTeamId, props.invitationId, props.invitationToken);
      toast.success('已拒绝团队邀请');
      window.history.replaceState({}, '', '/team');
      const nextTeamId = teams?.items[0]?.teamId;
      if (nextTeamId) {
        await requestEmbeddedTeamSwitch(nextTeamId);
        return;
      }
      await loadTeams();
    } catch (cause) {
      setError(cause);
    } finally {
      setInviteBusy(false);
    }
  };

  if (loading && !teams) return <ProductSkeleton rows={4} />;
  if (error && !teams) return <ProductError error={error} onRetry={() => void loadTeams()} />;
  if (!teamId) {
    if (teams?.invitations.length) {
      return (
        <main className="kb2-team-page">
          <header className="kb2-team-header">
            <div className="kb2-team-header__identity">
              <h1>团队管理</h1>
            </div>
            <span className="kb2-team-member-count">待处理邀请</span>
          </header>
          <section className="kb2-pending-invitations" aria-label="待处理邀请">
            {teams.invitations.map((invitation) => (
              <div key={invitation.invitationId}>
                <StatusTag value="待加入" tone="warning" dot />
                <strong>{invitation.teamName}</strong>
                <span>邀请有效期至 {new Date(invitation.expiresAt).toLocaleString('zh-CN')}</span>
                {invitation.invitationId === props.invitationId ? (
                  <span className="kb2-row-actions">
                    <ProductButton busy={inviteBusy} onClick={() => void rejectInvite()}>
                      拒绝邀请
                    </ProductButton>
                    <ProductButton
                      tone="primary"
                      busy={inviteBusy}
                      onClick={() => void acceptInvite()}
                    >
                      加入团队
                    </ProductButton>
                  </span>
                ) : (
                  <span className="kb2-table-muted">请从 DSH 团队管理的该待邀请入口处理</span>
                )}
              </div>
            ))}
          </section>
        </main>
      );
    }
    return (
      <ProductEmpty title="尚未加入团队" description="接受团队邀请后即可管理成员、部门和群组。" />
    );
  }

  return (
    <main className="kb2-team-page">
      <header className="kb2-team-header">
        <div className="kb2-team-header__identity">
          <h1>团队管理</h1>
          <TeamPicker
            teams={teams?.items ?? []}
            value={teamId}
            busy={switchingTeam}
            onSelect={(nextTeamId) => void switchTeam(nextTeamId)}
          />
        </div>
        <div className="kb2-team-header__actions">
          <span className="kb2-team-member-count">
            {`共 ${allMembers.filter((member) => member.status === 'active').length} 名成员`}
          </span>
        </div>
      </header>

      {teamSwitchError ? (
        <div className="kb2-team-switch-error" role="alert">
          无法切换团队。请从 DSH 团队管理入口重试。
        </div>
      ) : null}
      {switchingTeam ? (
        <div className="kb2-team-loading" role="status">
          正在切换团队…
        </div>
      ) : null}

      {props.invitationId ? (
        <section className="kb2-invitation-banner" role="status">
          <div>
            <strong>收到团队邀请</strong>
            <span>接受后即可在团队列表和知识库协作者候选中出现。</span>
          </div>
          <div>
            <ProductButton busy={inviteBusy} onClick={() => void rejectInvite()}>
              拒绝邀请
            </ProductButton>
            <ProductButton busy={inviteBusy} tone="primary" onClick={() => void acceptInvite()}>
              加入团队
            </ProductButton>
          </div>
        </section>
      ) : null}

      {teams?.invitations.length ? (
        <section className="kb2-pending-invitations" aria-label="待处理邀请">
          {teams.invitations.map((invitation) => (
            <div key={invitation.invitationId}>
              <StatusTag value="待加入" tone="warning" dot />
              <strong>{invitation.teamName}</strong>
              <span>邀请有效期至 {new Date(invitation.expiresAt).toLocaleString('zh-CN')}</span>
              <span className="kb2-table-muted">请从 DSH 团队管理的待邀请入口处理</span>
            </div>
          ))}
        </section>
      ) : null}

      <section className="kb2-team-toolbar">
        <nav className="kb2-team-tabs" aria-label="团队管理">
          {(
            [
              [
                'member',
                '成员',
                allMembers.length +
                  (teams?.invitations.filter((invitation) => invitation.teamId === teamId).length ??
                    0),
              ],
              ['department', '部门', allDepartments.length],
              ['group', '群组', allGroups.length],
            ] as const
          ).map(([value, label, count]) => (
            <button
              type="button"
              key={value}
              className={tab === value ? 'is-active' : ''}
              aria-current={tab === value ? 'page' : undefined}
              onClick={() => setTab(value)}
            >
              {label}
              <span>{count}</span>
            </button>
          ))}
        </nav>

        <div className="kb2-team-toolbar__actions">
          <label className="kb2-team-search">
            <SearchIcon className="kb2-team-search__icon" boxSize={4} aria-hidden="true" />
            <ProductInput
              value={keyword}
              placeholder={
                tab === 'member' ? '搜索成员' : tab === 'department' ? '搜索部门' : '搜索群组'
              }
              aria-label="搜索当前团队内容"
              onChange={(event) => setKeyword(event.target.value)}
            />
          </label>
          {tab === 'member' ? (
            <ProductSelect
              value={status}
              aria-label="筛选成员状态"
              onChange={(event) => setStatus(event.target.value)}
            >
              <option value="">全部状态</option>
              <option value="active">活跃</option>
              <option value="pending">待邀请</option>
              <option value="leave">已离开</option>
            </ProductSelect>
          ) : null}
          {tab === 'member' && isOwner ? (
            <>
              <ProductButton onClick={() => setDialog({ kind: 'transfer-team' })}>
                转让团队
              </ProductButton>
              <ProductButton tone="primary" onClick={() => setDialog({ kind: 'invite' })}>
                <AddIcon /> 邀请成员
              </ProductButton>
            </>
          ) : null}
          {tab === 'department' && isOwner && !currentDepartmentId ? (
            <ProductButton tone="primary" onClick={() => setDialog({ kind: 'department' })}>
              <AddIcon /> 创建部门
            </ProductButton>
          ) : null}
          {tab === 'department' && isOwner && !currentDepartmentId ? (
            <ProductButton
              onClick={() =>
                setDialog({
                  kind: 'department-members',
                  departmentId: ROOT_DEPARTMENT_ID,
                  name: selectedTeam?.name ?? '团队',
                })
              }
            >
              <SettingsIcon /> 管理成员
            </ProductButton>
          ) : null}
          {tab === 'group' && isOwner ? (
            <ProductButton tone="primary" onClick={() => setDialog({ kind: 'group' })}>
              <AddIcon /> 创建群组
            </ProductButton>
          ) : null}
        </div>
      </section>

      {tab === 'department' ? (
        <nav className="kb2-team-path" aria-label="部门路径">
          <button type="button" onClick={() => setCurrentDepartmentId(null)}>
            {selectedTeam?.name ?? '团队'}
          </button>
          {currentDepartmentTrail.map((department) => (
            <span key={department.departmentId}>
              <ChevronRightIcon boxSize={3} aria-hidden="true" />
              <button
                type="button"
                onClick={() => {
                  setCurrentDepartmentId(department.departmentId);
                  setKeyword('');
                  setDebouncedKeyword('');
                }}
              >
                {department.name}
              </button>
            </span>
          ))}
        </nav>
      ) : null}

      {error ? <ProductError error={error} onRetry={() => void loadAll(teamId)} /> : null}
      {refreshing && !loading ? (
        <div className="kb2-team-loading" role="status">
          正在更新…
        </div>
      ) : null}
      {loading ? <ProductSkeleton rows={3} /> : null}

      {!loading && tab === 'member' ? (
        <MemberTable
          team={selectedTeam}
          members={members}
          departments={allDepartments}
          isOwner={isOwner}
          onEditDepartments={(member) => setDialog({ kind: 'member-departments', item: member })}
          onRemove={(member) =>
            requestConfirm({
              title: '移除成员',
              description: `确认将 ${member.name} 移出团队？其知识库权限会立即失效。`,
              confirmLabel: '移除成员',
              action: async () => {
                await run(() => removeTeamMember(teamId, member.memberId), '成员已移除');
              },
            })
          }
          onRevoke={(member) =>
            requestConfirm({
              title: '撤销邀请',
              description: `确认撤销发送给 ${member.name} 的团队邀请？`,
              confirmLabel: '撤销邀请',
              action: async () => {
                await run(
                  () => revokeTeamInvitation(teamId, member.memberId.replace('pending:', '')),
                  '邀请已撤销',
                );
              },
            })
          }
        />
      ) : null}

      {!loading && tab === 'department' ? (
        <DepartmentTable
          team={selectedTeam}
          currentDepartment={currentDepartment}
          departments={departments}
          members={departmentMembers}
          isOwner={isOwner}
          onCreateChild={(item) =>
            setDialog({ kind: 'department', parentDepartmentId: item.departmentId })
          }
          onEdit={(item) => setDialog({ kind: 'department', item })}
          onMove={(item) => setDialog({ kind: 'department-move', item })}
          onMembers={(departmentId, name) =>
            setDialog({ kind: 'department-members', departmentId, name })
          }
          onOpen={(item) => {
            setCurrentDepartmentId(item.departmentId);
            setKeyword('');
            setDebouncedKeyword('');
          }}
          onMemberRemove={(member) => {
            const departmentId = currentDepartmentId ?? ROOT_DEPARTMENT_ID;
            void run(
              () =>
                setMemberDepartments(
                  teamId,
                  member.memberId,
                  member.departmentIds.filter((id) => id !== departmentId),
                ),
              '成员已移出部门',
            );
          }}
          onDelete={(item) =>
            requestConfirm({
              title: '删除部门',
              description: `确认删除部门“${item.name}”？该部门关联的知识库 ACL 会立即失效。`,
              confirmLabel: '删除部门',
              action: async () => {
                await run(
                  () => deleteDepartment(teamId, item.departmentId, item.version),
                  '部门已删除',
                );
              },
            })
          }
        />
      ) : null}

      {!loading && tab === 'group' ? (
        <GroupTable
          groups={groups}
          members={allMembers.filter((member) => member.status === 'active')}
          isOwner={isOwner}
          currentMemberId={selectedTeam?.memberId}
          onEdit={(item) => setDialog({ kind: 'group', item })}
          onMembers={(item) => setDialog({ kind: 'group-members', item })}
          onTransfer={(item) => setDialog({ kind: 'transfer-group', item })}
          onDelete={(item) =>
            requestConfirm({
              title: '删除群组',
              description: `确认删除群组“${item.name}”？该群组关联的知识库 ACL 会立即失效。`,
              confirmLabel: '删除群组',
              action: async () => {
                await run(() => deleteGroup(teamId, item.groupId), '群组已删除');
              },
            })
          }
        />
      ) : null}

      <TeamMemberPickerDialog
        target={
          dialog.kind === 'department-members'
            ? {
                kind: 'department',
                teamId,
                departmentId: dialog.departmentId,
                name: dialog.name,
              }
            : dialog.kind === 'group-members'
              ? { kind: 'group', teamId, group: dialog.item }
              : null
        }
        members={allMembers}
        departments={allDepartments}
        teamOwner={isOwner}
        currentMemberId={selectedTeam?.memberId}
        onClose={() => setDialog({ kind: null })}
        onSaved={async (message) => {
          setDialog({ kind: null });
          toast.success(message);
          await loadAll(teamId);
          setRefreshRevision((value) => value + 1);
        }}
      />

      <TeamDialogs
        dialog={dialog}
        team={selectedTeam}
        teamId={teamId}
        members={allMembers}
        departments={allDepartments}
        groups={groups}
        currentMemberId={selectedTeam?.memberId}
        onClose={() => setDialog({ kind: null })}
        onSaved={async (message, invitation) => {
          setDialog({ kind: null });
          if (invitation) setInvitationResult(invitation);
          toast.success(message);
          await loadAll(teamId);
          setRefreshRevision((value) => value + 1);
        }}
      />

      <ProductModal
        open={Boolean(confirm)}
        title={confirm?.title ?? ''}
        onClose={() => {
          if (!confirmBusy) setConfirm(null);
        }}
        footer={
          <>
            <ProductButton disabled={confirmBusy} onClick={() => setConfirm(null)}>
              取消
            </ProductButton>
            <ProductButton tone="danger" busy={confirmBusy} onClick={() => void confirmAction()}>
              {confirm?.confirmLabel ?? '确认'}
            </ProductButton>
          </>
        }
      >
        <p className="kb2-confirm-copy">{confirm?.description}</p>
      </ProductModal>

      <ProductModal
        open={Boolean(invitationResult)}
        title="邀请已创建"
        onClose={() => setInvitationResult(null)}
        footer={<ProductButton onClick={() => setInvitationResult(null)}>关闭</ProductButton>}
      >
        <div className="kb2-invite-result">
          <p>{`将链接发送给 ${invitationResult?.name ?? '受邀成员'}，链接只可使用一次。`}</p>
          <div className="kb2-invite-result__link">
            <ProductInput readOnly value={invitationResult?.link ?? ''} />
            <ProductButton
              onClick={() => {
                if (!invitationResult?.link) return;
                void navigator.clipboard
                  .writeText(invitationResult.link)
                  .then(() => toast.success('邀请链接已复制'))
                  .catch((cause) => setError(cause));
              }}
            >
              <CopyIcon /> 复制
            </ProductButton>
          </div>
          <span>
            {invitationResult
              ? `有效期至 ${new Date(invitationResult.expiresAt).toLocaleString('zh-CN')}`
              : ''}
          </span>
        </div>
      </ProductModal>
    </main>
  );
}

function formatTeamDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN');
}

function pendingMemberRows(
  teamId: string,
  invitations: TeamListResult['invitations'],
): TeamMember[] {
  return invitations
    .filter((invitation) => invitation.teamId === teamId)
    .map((invitation) => ({
      memberId: `pending:${invitation.invitationId}`,
      accountId: '',
      name: invitation.invitedName,
      avatarUrl: null,
      status: 'pending',
      role: 'member',
      departmentIds: [],
      groupIds: [],
      joinedAt: invitation.expiresAt,
      updatedAt: invitation.expiresAt,
      expiresAt: invitation.expiresAt,
      version: 1,
    }));
}

function TeamPicker(props: {
  teams: TeamSummary[];
  value: string;
  busy: boolean;
  onSelect: (teamId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [keyword, setKeyword] = useState('');
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const selected = props.teams.find((team) => team.teamId === props.value);
  const normalized = keyword.trim().toLocaleLowerCase('zh-CN');
  const filtered = props.teams.filter(
    (team) => normalized.length === 0 || team.name.toLocaleLowerCase('zh-CN').includes(normalized),
  );

  useEffect(() => {
    if (!open) setKeyword('');
    if (!open) return;
    const timer = window.setTimeout(() => searchRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="kb2-team-picker-trigger"
        aria-label="搜索或切换团队"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-busy={props.busy || undefined}
        disabled={props.busy}
        onClick={() => setOpen((current) => !current)}
      >
        <span>{selected?.name ?? '选择团队'}</span>
        <ChevronRightIcon boxSize={3.5} transform="rotate(90deg)" />
      </button>
      <ProductMenu
        open={open}
        onClose={() => setOpen(false)}
        triggerElement={triggerRef.current}
        align="left"
        minWidth={190}
      >
        <div className="kb2-team-picker-search">
          <SearchIcon boxSize={4} aria-hidden="true" />
          <ProductInput
            ref={searchRef}
            value={keyword}
            placeholder="搜索团队"
            aria-label="搜索团队"
            autoFocus
            onChange={(event) => setKeyword(event.target.value)}
          />
        </div>
        <div className="kb2-team-picker-list" role="none">
          {filtered.map((team) => (
            <ProductMenuItem
              key={team.teamId}
              onClick={() => {
                setOpen(false);
                props.onSelect(team.teamId);
              }}
            >
              <span className="kb2-team-picker-option">
                <strong>{team.name}</strong>
                {team.memberId === team.ownerMemberId ? <small>我的团队</small> : null}
              </span>
            </ProductMenuItem>
          ))}
          {filtered.length === 0 ? <p className="kb2-team-picker-empty">没有匹配的团队</p> : null}
        </div>
      </ProductMenu>
    </>
  );
}

function MemberTable(props: {
  team?: TeamSummary;
  members: TeamMember[];
  departments: TeamDepartment[];
  isOwner: boolean;
  onRemove: (member: TeamMember) => void;
  onRevoke: (member: TeamMember) => void;
  onEditDepartments: (member: TeamMember) => void;
}) {
  return (
    <div className="kb2-team-table-wrap">
      <div className="kb2-team-table-head kb2-team-table-head--member">
        <span>成员名</span>
        <span>DSH 账号</span>
        <span>部门</span>
        <span>状态</span>
        <span>加入时间</span>
        <span>操作</span>
      </div>
      {props.members.map((member) => (
        <div className="kb2-team-table-row kb2-team-table-row--member" key={member.memberId}>
          <div className="kb2-team-entity">
            <span className="kb2-team-avatar">
              {member.avatarUrl ? <img src={member.avatarUrl} alt="" /> : member.name.slice(0, 1)}
            </span>
            <div>
              <strong>{member.name}</strong>
              <small>{member.role === 'owner' ? '团队所有者' : '团队成员'}</small>
            </div>
          </div>
          <span className="kb2-table-muted">
            {member.accountId || '—'}
            {member.contact ? <small>{member.contact}</small> : null}
          </span>
          <div className="kb2-team-tags">
            {(() => {
              const names = member.departmentIds.flatMap((id) => {
                if (id === ROOT_DEPARTMENT_ID) return [props.team?.name ?? '团队'];
                const name = props.departments.find(
                  (department) => department.departmentId === id,
                )?.name;
                return name ? [name] : [];
              });
              return names.length ? (
                names.map((name, index) => <StatusTag key={`${name}:${index}`} value={name} />)
              ) : (
                <span className="kb2-table-muted">—</span>
              );
            })()}
          </div>
          <StatusTag value={statusLabel(member.status)} tone={statusTone(member.status)} dot />
          <span className="kb2-table-muted">
            {member.status === 'pending' && member.expiresAt
              ? `邀请有效期至 ${formatTeamDate(member.expiresAt)}`
              : formatTeamDate(member.joinedAt)}
          </span>
          <div className="kb2-row-actions">
            {props.isOwner && member.status === 'active' && member.role !== 'owner' ? (
              <>
                <ProductButton size="sm" onClick={() => props.onEditDepartments(member)}>
                  设置部门
                </ProductButton>
                <ProductIconButton
                  label={`移除 ${member.name}`}
                  tone="danger"
                  onClick={() => props.onRemove(member)}
                >
                  <DeleteIcon />
                </ProductIconButton>
              </>
            ) : null}
            {props.isOwner && member.status === 'pending' ? (
              <ProductButton size="sm" onClick={() => props.onRevoke(member)}>
                撤销邀请
              </ProductButton>
            ) : null}
          </div>
        </div>
      ))}
      {props.members.length === 0 ? (
        <ProductEmpty title="暂无成员" description="邀请成员后即可分配部门和群组。" />
      ) : null}
    </div>
  );
}

function MoreActionsMenu(props: {
  label: string;
  actions: Array<{
    label: string;
    icon: ReactNode;
    danger?: boolean;
    disabled?: boolean;
    onClick: () => void;
  }>;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const closeTimer = useRef<number | null>(null);

  const cancelClose = () => {
    if (closeTimer.current != null) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };
  const openMenu = () => {
    cancelClose();
    setOpen(true);
  };
  const scheduleClose = () => {
    cancelClose();
    closeTimer.current = window.setTimeout(() => setOpen(false), 180);
  };

  useEffect(() => cancelClose, []);

  return (
    <>
      <ProductIconButton
        ref={triggerRef}
        label={props.label}
        className="kb2-row-more"
        aria-haspopup="menu"
        aria-expanded={open}
        onMouseEnter={openMenu}
        onFocus={openMenu}
        onClick={openMenu}
      >
        <HamburgerIcon />
      </ProductIconButton>
      <ProductMenu
        open={open}
        onClose={() => setOpen(false)}
        triggerElement={triggerRef.current}
        align="right"
        minWidth={168}
      >
        <div onMouseEnter={cancelClose} onMouseLeave={scheduleClose}>
          {props.actions.map((action) => (
            <ProductMenuItem
              key={action.label}
              icon={action.icon}
              danger={action.danger}
              disabled={action.disabled}
              onClick={() => {
                setOpen(false);
                action.onClick();
              }}
            >
              {action.label}
            </ProductMenuItem>
          ))}
        </div>
      </ProductMenu>
    </>
  );
}

function DepartmentTable(props: {
  team?: TeamSummary;
  currentDepartment: TeamDepartment | null;
  departments: TeamDepartment[];
  members: TeamMember[];
  isOwner: boolean;
  onCreateChild: (item: TeamDepartment) => void;
  onEdit: (item: TeamDepartment) => void;
  onMove: (item: TeamDepartment) => void;
  onMembers: (departmentId: string, name: string) => void;
  onOpen: (item: TeamDepartment) => void;
  onMemberRemove: (member: TeamMember) => void;
  onDelete: (item: TeamDepartment) => void;
}) {
  const currentName = props.currentDepartment?.name ?? props.team?.name ?? '团队';
  const empty = props.departments.length === 0 && props.members.length === 0;
  return (
    <div className={`kb2-department-layout${props.currentDepartment ? ' has-side' : ''}`}>
      <div className="kb2-team-table-wrap">
        <div className="kb2-team-table-head kb2-team-table-head--department">
          <span>名称</span>
          <span>直属成员</span>
          <span>子部门</span>
          <span>操作</span>
        </div>
        {props.departments.map((department) => (
          <div
            className="kb2-team-table-row kb2-team-table-row--department"
            key={department.departmentId}
          >
            <button
              type="button"
              className="kb2-team-entity kb2-team-entity--link"
              onClick={() => props.onOpen(department)}
            >
              <span className="kb2-team-avatar">{department.name.slice(0, 1)}</span>
              <span>
                <strong>{department.name}</strong>
                <small>{department.description || '暂无介绍'}</small>
              </span>
              <ChevronRightIcon boxSize={3.5} />
            </button>
            <span>{department.memberCount} 人</span>
            <span>{department.childCount} 个</span>
            <div className="kb2-row-actions">
              {props.isOwner ? (
                <MoreActionsMenu
                  label={`${department.name} 的更多操作`}
                  actions={[
                    {
                      label: '编辑信息',
                      icon: <EditIcon />,
                      onClick: () => props.onEdit(department),
                    },
                    {
                      label: '移动',
                      icon: <RepeatIcon />,
                      onClick: () => props.onMove(department),
                    },
                    {
                      label: '删除',
                      icon: <DeleteIcon />,
                      danger: true,
                      disabled: department.childCount > 0 || department.memberCount > 0,
                      onClick: () => props.onDelete(department),
                    },
                  ]}
                />
              ) : null}
            </div>
          </div>
        ))}
        {props.members.map((member) => (
          <div className="kb2-team-table-row kb2-team-table-row--department" key={member.memberId}>
            <div className="kb2-team-entity">
              <span className="kb2-team-avatar">
                {member.avatarUrl ? <img src={member.avatarUrl} alt="" /> : member.name.slice(0, 1)}
              </span>
              <span>
                <strong>{member.name}</strong>
                <small>{member.accountId}</small>
              </span>
            </div>
            <span>直属成员</span>
            <span>—</span>
            <div className="kb2-row-actions">
              {props.isOwner ? (
                <MoreActionsMenu
                  label={`${member.name} 的更多操作`}
                  actions={[
                    {
                      label: '移出部门',
                      icon: <ExternalLinkIcon />,
                      danger: true,
                      onClick: () => props.onMemberRemove(member),
                    },
                  ]}
                />
              ) : null}
            </div>
          </div>
        ))}
        {empty ? (
          <ProductEmpty
            title={props.currentDepartment ? '暂无子部门或成员' : '暂无部门'}
            description={
              props.currentDepartment
                ? '可在右侧创建子部门或管理直属成员。'
                : '创建部门后即可组织团队成员。'
            }
          />
        ) : null}
      </div>

      {props.currentDepartment ? (
        <aside className="kb2-department-side" aria-label={`${currentName}部门信息`}>
          <div className="kb2-department-side__identity">
            <span className="kb2-team-avatar">
              {props.currentDepartment.avatarUrl ? (
                <img src={props.currentDepartment.avatarUrl} alt="" />
              ) : (
                props.currentDepartment.name.slice(0, 1)
              )}
            </span>
            <strong>{props.currentDepartment.name}</strong>
            {props.isOwner ? (
              <ProductIconButton
                label="编辑部门信息"
                onClick={() => props.onEdit(props.currentDepartment!)}
              >
                <EditIcon />
              </ProductIconButton>
            ) : null}
          </div>
          <p>{props.currentDepartment.description || '暂无介绍'}</p>
          <dl>
            <div>
              <dt>直属成员</dt>
              <dd>{props.currentDepartment.memberCount}</dd>
            </div>
            <div>
              <dt>子部门</dt>
              <dd>{props.currentDepartment.childCount}</dd>
            </div>
          </dl>
          {props.isOwner ? (
            <div className="kb2-department-side__actions">
              <strong>操作</strong>
              <ProductButton
                size="sm"
                onClick={() => props.onCreateChild(props.currentDepartment!)}
              >
                <AddIcon /> 创建子部门
              </ProductButton>
              <ProductButton
                size="sm"
                onClick={() =>
                  props.onMembers(
                    props.currentDepartment!.departmentId,
                    props.currentDepartment!.name,
                  )
                }
              >
                <SettingsIcon /> 管理成员
              </ProductButton>
              <ProductButton size="sm" onClick={() => props.onMove(props.currentDepartment!)}>
                <RepeatIcon /> 移动部门
              </ProductButton>
              <ProductButton
                size="sm"
                tone="danger"
                disabled={
                  props.currentDepartment.childCount > 0 || props.currentDepartment.memberCount > 0
                }
                onClick={() => props.onDelete(props.currentDepartment!)}
              >
                <DeleteIcon /> 删除部门
              </ProductButton>
            </div>
          ) : null}
        </aside>
      ) : null}
    </div>
  );
}

function GroupTable(props: {
  groups: TeamGroup[];
  members: TeamMember[];
  isOwner: boolean;
  currentMemberId?: string;
  onEdit: (item: TeamGroup) => void;
  onMembers: (item: TeamGroup) => void;
  onTransfer: (item: TeamGroup) => void;
  onDelete: (item: TeamGroup) => void;
}) {
  return (
    <div className="kb2-team-table-wrap">
      <div className="kb2-team-table-head kb2-team-table-head--group">
        <span>群组名称</span>
        <span>所有者</span>
        <span>成员</span>
        <span>操作</span>
      </div>
      {props.groups.map((group) => {
        const myRole = group.members.find(
          (member) => member.memberId === props.currentMemberId,
        )?.role;
        const canManage = props.isOwner || myRole === 'owner' || myRole === 'admin';
        const canTransfer = props.isOwner || myRole === 'owner';
        return (
          <div className="kb2-team-table-row kb2-team-table-row--group" key={group.groupId}>
            <div className="kb2-team-entity">
              <span className="kb2-team-avatar">{group.name.slice(0, 1)}</span>
              <div>
                <strong>{group.name}</strong>
                <small>{group.groupId}</small>
              </div>
            </div>
            <span>
              {props.members.find((member) => member.memberId === group.ownerMemberId)?.name ??
                group.ownerMemberId}
            </span>
            <div className="kb2-team-tags">
              {group.members.slice(0, 4).map((member) => (
                <StatusTag
                  key={member.memberId}
                  value={member.name}
                  tone={member.role === 'owner' ? 'purple' : 'neutral'}
                />
              ))}
              {group.members.length > 4 ? (
                <StatusTag value={`+${group.members.length - 4}`} />
              ) : null}
            </div>
            <div className="kb2-row-actions">
              {canManage ? (
                <MoreActionsMenu
                  label={`${group.name} 的更多操作`}
                  actions={[
                    {
                      label: '编辑信息',
                      icon: <EditIcon />,
                      onClick: () => props.onEdit(group),
                    },
                    {
                      label: '管理成员',
                      icon: <SettingsIcon />,
                      onClick: () => props.onMembers(group),
                    },
                    ...(canTransfer
                      ? [
                          {
                            label: '转让所有者',
                            icon: <ExternalLinkIcon />,
                            onClick: () => props.onTransfer(group),
                          },
                          {
                            label: '删除',
                            icon: <DeleteIcon />,
                            danger: true,
                            onClick: () => props.onDelete(group),
                          },
                        ]
                      : []),
                  ]}
                />
              ) : null}
            </div>
          </div>
        );
      })}
      {props.groups.length === 0 ? (
        <ProductEmpty title="暂无群组" description="创建群组后可一次授予多名成员相同权限。" />
      ) : null}
    </div>
  );
}

function DepartmentLogoField(props: {
  value: string | null;
  disabled: boolean;
  onChange: (value: string | null) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const choose = async (file: File | null) => {
    if (!file || props.disabled) return;
    setBusy(true);
    props.onBusyChange(true);
    setError('');
    try {
      props.onChange(await compressDepartmentLogo(file));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '图片处理失败');
    } finally {
      setBusy(false);
      props.onBusyChange(false);
    }
  };

  return (
    <div className="kb2-field kb2-department-logo-field">
      <span className="kb2-field__label">部门 Logo</span>
      <div className={`kb2-department-logo${props.value ? ' has-image' : ''}`}>
        {props.value ? (
          <>
            <img src={props.value} alt="部门 Logo 预览" />
            <div className="kb2-department-logo__actions">
              <ProductButton
                size="sm"
                busy={busy}
                disabled={props.disabled}
                onClick={() => inputRef.current?.click()}
              >
                更换图片
              </ProductButton>
              <ProductIconButton
                label="移除部门 Logo"
                disabled={props.disabled || busy}
                onClick={() => props.onChange(null)}
              >
                <DeleteIcon />
              </ProductIconButton>
            </div>
          </>
        ) : (
          <button
            type="button"
            className="kb2-department-logo__dropzone"
            disabled={props.disabled || busy}
            aria-label="选择部门 Logo"
            onClick={() => inputRef.current?.click()}
          >
            <AddIcon boxSize={8} />
            <strong>{busy ? '正在处理图片…' : '选择图片'}</strong>
            <span>支持 PNG、JPEG、WebP，原图不超过 5 MB</span>
          </button>
        )}
        <input
          ref={inputRef}
          type="file"
          hidden
          accept="image/png,image/jpeg,image/webp"
          aria-label="选择部门 Logo 文件"
          disabled={props.disabled || busy}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0] ?? null;
            event.currentTarget.value = '';
            void choose(file);
          }}
        />
      </div>
      <span className={error ? 'kb2-field__error' : 'kb2-field__hint'}>
        {error ||
          `图片会裁剪为方形，最大 ${Math.round(MAX_DEPARTMENT_LOGO_SOURCE_BYTES / 1024 / 1024)} MB`}
      </span>
    </div>
  );
}

function TransferOwnerPicker(props: {
  members: TeamMember[];
  value: string;
  onChange: (memberId: string) => void;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const suppressFocusOpen = useRef(false);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const selected = props.members.find((member) => member.memberId === props.value);
  const normalized = query.trim().toLocaleLowerCase('zh-CN');
  const filtered = props.members.filter(
    (member) =>
      normalized.length === 0 ||
      member.name.toLocaleLowerCase('zh-CN').includes(normalized) ||
      member.accountId.toLocaleLowerCase('zh-CN').includes(normalized),
  );

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (event.target instanceof Node && rootRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);

  useEffect(() => {
    setQuery(selected?.name ?? '');
  }, [selected?.memberId, selected?.name]);

  const select = (member: TeamMember) => {
    suppressFocusOpen.current = true;
    props.onChange(member.memberId);
    setQuery(member.name);
    setOpen(false);
  };

  return (
    <div ref={rootRef} className="kb2-transfer-picker">
      <div className="kb2-transfer-picker__input">
        {selected?.avatarUrl ? (
          <img src={selected.avatarUrl} alt="" />
        ) : (
          <SearchIcon boxSize={4} aria-hidden="true" />
        )}
        <ProductInput
          role="combobox"
          value={query}
          placeholder="搜索成员"
          aria-label="搜索目标所有者"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls="kb2-transfer-owner-options"
          aria-activedescendant={
            open && filtered[activeIndex]
              ? `kb2-transfer-owner-${filtered[activeIndex]!.memberId}`
              : undefined
          }
          onFocus={() => {
            if (suppressFocusOpen.current) {
              suppressFocusOpen.current = false;
              return;
            }
            setOpen(true);
            setActiveIndex(0);
          }}
          onChange={(event) => {
            suppressFocusOpen.current = false;
            setQuery(event.target.value);
            setOpen(true);
            setActiveIndex(0);
            if (props.value) props.onChange('');
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              setOpen(false);
            } else if (event.key === 'ArrowDown') {
              event.preventDefault();
              setOpen(true);
              setActiveIndex((index) => Math.min(filtered.length - 1, index + 1));
            } else if (event.key === 'ArrowUp') {
              event.preventDefault();
              setOpen(true);
              setActiveIndex((index) => Math.max(0, index - 1));
            } else if (event.key === 'Enter' && open && filtered[activeIndex]) {
              event.preventDefault();
              select(filtered[activeIndex]!);
            }
          }}
        />
      </div>
      {open ? (
        <div
          id="kb2-transfer-owner-options"
          className="kb2-transfer-picker__options"
          role="listbox"
          aria-label="目标所有者候选"
        >
          {filtered.map((member, index) => (
            <button
              id={`kb2-transfer-owner-${member.memberId}`}
              key={member.memberId}
              type="button"
              role="option"
              aria-selected={member.memberId === props.value}
              className={index === activeIndex ? 'is-active' : ''}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => select(member)}
            >
              <span className="kb2-team-avatar">
                {member.avatarUrl ? <img src={member.avatarUrl} alt="" /> : member.name.slice(0, 1)}
              </span>
              <span>
                <strong>{member.name}</strong>
                <small>{member.accountId}</small>
              </span>
            </button>
          ))}
          {filtered.length === 0 ? <p>没有匹配的 active 成员</p> : null}
        </div>
      ) : null}
    </div>
  );
}

function TeamDialogs(props: {
  dialog: DialogState;
  team?: TeamSummary;
  teamId: string;
  members: TeamMember[];
  departments: TeamDepartment[];
  groups: TeamGroup[];
  currentMemberId?: string;
  onClose: () => void;
  onSaved: (message: string, invitation?: InvitationResult) => Promise<void>;
}) {
  const [text, setText] = useState('');
  const [secondary, setSecondary] = useState('');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [logoBusy, setLogoBusy] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [movingParentId, setMovingParentId] = useState('');
  const [confirmingTransfer, setConfirmingTransfer] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (!props.dialog.kind) return;
    setError(null);
    setText(
      props.dialog.kind === 'department' || props.dialog.kind === 'group'
        ? (props.dialog.item?.name ?? '')
        : '',
    );
    setSecondary(props.dialog.kind === 'department' ? (props.dialog.item?.description ?? '') : '');
    setAvatarUrl(
      props.dialog.kind === 'department' ? (props.dialog.item?.avatarUrl ?? null) : null,
    );
    setLogoBusy(false);
    setMovingParentId('');
    setConfirmingTransfer(false);
    setSelectedIds(
      props.dialog.kind === 'member-departments' ? props.dialog.item.departmentIds : [],
    );
  }, [props.dialog, props.members]);

  if (
    !props.dialog.kind ||
    props.dialog.kind === 'department-members' ||
    props.dialog.kind === 'group-members'
  ) {
    return null;
  }

  const activeMembers = props.members.filter((member) => member.status === 'active');
  const needsText =
    props.dialog.kind === 'invite' ||
    props.dialog.kind === 'department' ||
    props.dialog.kind === 'group';
  const memberPicker = props.dialog.kind === 'member-departments';
  const transfer = props.dialog.kind === 'transfer-team' || props.dialog.kind === 'transfer-group';
  const transferGroup = props.dialog.kind === 'transfer-group' ? props.dialog.item : null;
  const teamOwner =
    props.dialog.kind === 'transfer-team' && props.team
      ? activeMembers.find((member) => member.memberId === props.team?.ownerMemberId)
      : undefined;
  const transferCandidates = activeMembers.filter((member) => {
    if (props.dialog.kind === 'transfer-team') {
      return member.memberId !== props.team?.memberId;
    }
    const groupMemberIds = new Set(transferGroup?.members.map((item) => item.memberId) ?? []);
    return member.memberId !== transferGroup?.ownerMemberId && groupMemberIds.has(member.memberId);
  });
  const selectedTransfer = activeMembers.find((member) => member.memberId === text);
  const valid =
    !needsText ||
    (props.dialog.kind === 'invite'
      ? text.trim().length > 0 && secondary.trim().length > 0
      : text.trim().length > 0);
  const formValid = !logoBusy && (transfer ? text.trim().length > 0 : valid);

  const save = async (confirmedTransfer = false) => {
    if (!formValid || saving) return;
    if (props.dialog.kind === 'transfer-team' && !confirmedTransfer) {
      setConfirmingTransfer(true);
      setError(null);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (props.dialog.kind === 'invite') {
        const result = await inviteTeamMember(props.teamId, {
          accountId: text.trim(),
          name: secondary.trim(),
        });
        await props.onSaved('邀请已创建', {
          link: invitationLink(props.teamId, result.invitationId, result.token),
          name: result.name,
          expiresAt: result.expiresAt,
        });
      } else if (props.dialog.kind === 'department') {
        if (props.dialog.item) {
          await updateDepartment(props.teamId, props.dialog.item.departmentId, {
            name: text.trim(),
            description: secondary.trim(),
            avatarUrl,
            version: props.dialog.item.version,
          });
          await props.onSaved('部门已更新');
        } else {
          await createDepartment(props.teamId, {
            name: text.trim(),
            description: secondary.trim(),
            parentDepartmentId: props.dialog.parentDepartmentId ?? null,
            avatarUrl,
          });
          await props.onSaved('部门已创建');
        }
      } else if (props.dialog.kind === 'department-move') {
        await moveDepartment(
          props.teamId,
          props.dialog.item.departmentId,
          movingParentId || null,
          props.dialog.item.version,
        );
        await props.onSaved('部门已移动');
      } else if (props.dialog.kind === 'member-departments') {
        await setMemberDepartments(props.teamId, props.dialog.item.memberId, selectedIds);
        await props.onSaved('成员部门已更新');
      } else if (props.dialog.kind === 'group') {
        if (props.dialog.item) {
          await updateGroup(
            props.teamId,
            props.dialog.item.groupId,
            text.trim(),
            props.dialog.item.version,
          );
          await props.onSaved('群组已更新');
        } else {
          await createGroup(props.teamId, text.trim());
          await props.onSaved('群组已创建');
        }
      } else if (props.dialog.kind === 'transfer-team') {
        if (!props.team) throw new Error('团队信息不可用');
        await transferTeamOwnership(props.teamId, text, props.team.version);
        await props.onSaved('团队所有权已转让');
      } else if (props.dialog.kind === 'transfer-group') {
        if (!text) throw new Error('请选择新的群组所有者');
        await transferGroupOwnership(
          props.teamId,
          props.dialog.item.groupId,
          text,
          props.dialog.item.version,
        );
        await props.onSaved('群组所有权已转让');
      }
    } catch (cause) {
      setError(cause);
    } finally {
      setSaving(false);
    }
  };

  const title =
    props.dialog.kind === 'invite'
      ? '邀请成员'
      : props.dialog.kind === 'member-departments'
        ? '设置成员部门'
        : props.dialog.kind === 'department'
          ? props.dialog.item
            ? '编辑部门'
            : '创建部门'
          : props.dialog.kind === 'department-move'
            ? '移动部门'
            : props.dialog.kind === 'group'
              ? props.dialog.item
                ? '编辑群组'
                : '创建群组'
              : props.dialog.kind === 'transfer-team'
                ? '转让团队'
                : '转让所有者';
  const primaryLabel =
    props.dialog.kind === 'transfer-team' && confirmingTransfer
      ? '确认转让'
      : transfer ||
          ((props.dialog.kind === 'department' || props.dialog.kind === 'group') &&
            !props.dialog.item)
        ? '确认'
        : '保存';

  return (
    <ProductModal
      open
      title={title}
      onClose={() => {
        if (!saving) props.onClose();
      }}
      contentClassName="kb2-team-modal"
      footer={
        <>
          <ProductButton
            disabled={saving}
            onClick={() => {
              if (confirmingTransfer) setConfirmingTransfer(false);
              else props.onClose();
            }}
          >
            取消
          </ProductButton>
          <ProductButton
            tone={confirmingTransfer ? 'danger' : 'primary'}
            busy={saving}
            disabled={!formValid}
            onClick={() => void save(confirmingTransfer)}
          >
            {primaryLabel}
          </ProductButton>
        </>
      }
    >
      {error ? <ProductError error={error} /> : null}
      {props.dialog.kind === 'department-move' ? (
        <div className="kb2-tree-picker" role="radiogroup" aria-label="目标部门">
          <label className={movingParentId === '' ? 'is-selected' : ''}>
            <input
              type="radio"
              name="department-parent"
              checked={movingParentId === ''}
              onChange={() => setMovingParentId('')}
            />
            <span>团队根部门</span>
          </label>
          {props.departments
            .filter((department) =>
              validDepartmentParentIds(
                props.departments,
                props.dialog.kind === 'department-move'
                  ? props.dialog.item.departmentId
                  : undefined,
              ).includes(department.departmentId),
            )
            .map((department) => (
              <label
                key={department.departmentId}
                className={movingParentId === department.departmentId ? 'is-selected' : ''}
                style={{ paddingLeft: `${12 + department.path.length * 20}px` }}
              >
                <input
                  type="radio"
                  name="department-parent"
                  checked={movingParentId === department.departmentId}
                  onChange={() => setMovingParentId(department.departmentId)}
                />
                <span>{department.name}</span>
              </label>
            ))}
        </div>
      ) : memberPicker ? (
        <div className="kb2-member-picker">
          <label>
            <input
              type="checkbox"
              checked={selectedIds.includes(ROOT_DEPARTMENT_ID)}
              onChange={(event) =>
                setSelectedIds((current) =>
                  event.target.checked
                    ? [...current, ROOT_DEPARTMENT_ID]
                    : current.filter((id) => id !== ROOT_DEPARTMENT_ID),
                )
              }
            />
            <span>{props.team?.name ?? '团队'}</span>
            <small>团队根部门</small>
          </label>
          {props.departments.map((department) => (
            <label key={department.departmentId}>
              <input
                type="checkbox"
                checked={selectedIds.includes(department.departmentId)}
                onChange={(event) =>
                  setSelectedIds((current) =>
                    event.target.checked
                      ? [...current, department.departmentId]
                      : current.filter((id) => id !== department.departmentId),
                  )
                }
              />
              <span>{department.name}</span>
              <small>{department.description}</small>
            </label>
          ))}
        </div>
      ) : transfer ? (
        confirmingTransfer ? (
          <div className="kb2-transfer-confirm" role="alert">
            <WarningIcon boxSize={5} />
            <div>
              <strong>确认转让团队所有权？</strong>
              <p>
                {`转让给 ${selectedTransfer?.name ?? '所选成员'} 后，你将失去团队所有者权限，且此操作不可撤销。`}
              </p>
            </div>
          </div>
        ) : (
          <div className="kb2-team-form">
            {props.dialog.kind === 'transfer-team' && props.team ? (
              <div className="kb2-transfer-team">
                <span className="kb2-team-avatar">
                  {teamOwner?.avatarUrl ? (
                    <img src={teamOwner.avatarUrl} alt="" />
                  ) : (
                    props.team.name.slice(0, 1)
                  )}
                </span>
                <strong>{props.team.name}</strong>
              </div>
            ) : null}
            <div className="kb2-field">
              <span className="kb2-field__label">目标所有者</span>
              <TransferOwnerPicker
                key={props.dialog.kind}
                members={transferCandidates}
                value={text}
                onChange={setText}
              />
            </div>
          </div>
        )
      ) : (
        <div className="kb2-team-form">
          {props.dialog.kind === 'department' ? (
            <DepartmentLogoField
              value={avatarUrl}
              disabled={saving}
              onChange={setAvatarUrl}
              onBusyChange={setLogoBusy}
            />
          ) : null}
          <ProductField
            label={
              props.dialog.kind === 'invite'
                ? 'DSH 账号 ID'
                : props.dialog.kind === 'department'
                  ? '部门名称'
                  : '群组名称'
            }
            error={text.length > 0 && !text.trim() ? '此项不能为空' : undefined}
          >
            <ProductInput
              value={text}
              onChange={(event) => setText(event.target.value)}
              autoFocus
            />
          </ProductField>
          {props.dialog.kind === 'invite' || props.dialog.kind === 'department' ? (
            <ProductField
              label={props.dialog.kind === 'invite' ? '显示名称' : '部门描述'}
              hint={
                props.dialog.kind === 'invite'
                  ? '受邀人必须使用同一 DSH 账号登录；待加入状态不会进入协作者候选。'
                  : undefined
              }
            >
              <ProductTextarea
                value={secondary}
                rows={5}
                maxLength={500}
                onChange={(event) => setSecondary(event.target.value)}
              />
            </ProductField>
          ) : null}
        </div>
      )}
    </ProductModal>
  );
}
