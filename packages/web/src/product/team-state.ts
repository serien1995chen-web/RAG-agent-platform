import { TEAM_ROOT_DEPARTMENT_ID } from '@kb/contracts';
import type { TeamDepartment, TeamMember } from './types';

export const ROOT_DEPARTMENT_ID = TEAM_ROOT_DEPARTMENT_ID;

export function validDepartmentParentIds(
  departments: ReadonlyArray<TeamDepartment>,
  movingDepartmentId?: string,
): string[] {
  return departments
    .filter(
      (department) =>
        department.departmentId !== movingDepartmentId &&
        !department.path.includes(movingDepartmentId ?? '__no_moving_department__'),
    )
    .map((department) => department.departmentId);
}

export function requiredTrimmed(value: string): string | null {
  const normalized = value.trim();
  return normalized.length > 0 ? normalized : '此项不能为空';
}

export function departmentTrail(
  departments: ReadonlyArray<TeamDepartment>,
  departmentId: string | null,
): TeamDepartment[] {
  if (!departmentId) return [];
  const byId = new Map(departments.map((department) => [department.departmentId, department]));
  const trail: TeamDepartment[] = [];
  let current = byId.get(departmentId);
  while (current) {
    trail.unshift(current);
    current = current.parentDepartmentId ? byId.get(current.parentDepartmentId) : undefined;
  }
  return trail;
}

export function directDepartmentMembers(
  members: ReadonlyArray<TeamMember>,
  departmentId: string,
): TeamMember[] {
  return members.filter(
    (member) => member.status === 'active' && member.departmentIds.includes(departmentId),
  );
}

export function visibleDepartmentRows(
  departments: ReadonlyArray<TeamDepartment>,
  parentDepartmentId: string | null,
  keyword: string,
): TeamDepartment[] {
  const normalized = keyword.trim().toLocaleLowerCase('zh-CN');
  if (normalized) {
    return departments.filter(
      (department) =>
        department.name.toLocaleLowerCase('zh-CN').includes(normalized) ||
        department.description.toLocaleLowerCase('zh-CN').includes(normalized),
    );
  }
  return departments.filter((department) => department.parentDepartmentId === parentDepartmentId);
}
