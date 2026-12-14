import type { TeamMember } from './types';

export function resolveMemberName(
  members: TeamMember[],
  memberId: string,
  fallback = '未知成员',
): string {
  return members.find((member) => member.memberId === memberId)?.name ?? fallback;
}

export function teamAccessDisplayName(
  teamName: string | undefined,
  ownershipMemberId: string,
  ownerName: string,
): string {
  const legacyName = `${ownershipMemberId}团队`;
  if (teamName && teamName !== legacyName) return teamName;
  if (ownerName && ownerName !== '未知成员' && ownerName !== '加载中…') {
    return `${ownerName}的团队`;
  }
  return '当前团队';
}
