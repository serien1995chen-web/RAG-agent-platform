import type {
  AuthorizationCheck,
  Collaborator,
  PermissionLevel,
} from './types';

export const COLLABORATOR_PERMISSIONS: ReadonlyArray<{
  value: Collaborator['permission'];
  label: string;
  description: string;
}> = [
  { value: 'read', label: '读权限', description: '可查看和检索知识库内容' },
  { value: 'write', label: '写权限', description: '可增加和变更知识库内容' },
  { value: 'manage', label: '管理员', description: '可管理配置、协作者和知识库' },
];

export function collaboratorKey(
  collaborator: Pick<Collaborator, 'subjectType' | 'subjectId'>,
): string {
  return `${collaborator.subjectType}:${collaborator.subjectId}`;
}
export function collaboratorSignature(
  collaborators: ReadonlyArray<
    Pick<Collaborator, 'subjectType' | 'subjectId' | 'permission'>
  >,
): string {
  return collaborators
    .map(
      (item) =>
        `${collaboratorKey(item)}=${item.permission}`,
    )
    .sort()
    .join('\n');
}

export function hasCollaboratorChanges(
  baseline: ReadonlyArray<Collaborator>,
  draft: ReadonlyArray<Collaborator>,
): boolean {
  return collaboratorSignature(baseline) !== collaboratorSignature(draft);
}

export function canEditCollaborators(access: AuthorizationCheck | null): boolean {
  return access?.permission === 'owner' || access?.permission === 'manage';
}

export function canAssignPermission(
  access: AuthorizationCheck | null,
  permission: PermissionLevel,
): boolean {
  if (!canEditCollaborators(access)) return false;
  return permission !== 'manage' || access?.isOwner === true;
}

export function canChangeCollaborator(
  access: AuthorizationCheck | null,
  currentMemberId: string,
  item: Pick<Collaborator, 'subjectType' | 'subjectId' | 'permission'>,
): boolean {
  if (!canEditCollaborators(access)) return false;
  if (item.subjectType === 'member' && item.subjectId === currentMemberId) return false;
  if (!canAssignPermission(access, item.permission)) return false;
  return item.permission !== 'manage' || access?.isOwner === true;
}
