import { randomUUID } from 'node:crypto';
import { apiHeaders } from './s4-app-harness';

interface CollaboratorItem {
  subjectType: 'member' | 'department' | 'group';
  subjectId: string;
  permission: 'read' | 'write' | 'manage';
}

interface CollaboratorSnapshot {
  items: CollaboratorItem[];
  permissionRevision: number;
}

async function responseJson<T>(response: Response): Promise<T> {
  const payload = (await response.json().catch(() => ({}))) as {
    success?: boolean;
    data?: T;
    error?: unknown;
  };
  if (!response.ok || payload.success !== true) {
    throw new Error(
      `collaborator request failed: ${response.status} ${JSON.stringify(payload.error ?? payload)}`,
    );
  }
  return payload.data as T;
}

export async function seedSpaceCollaborators(input: {
  baseUrl: string;
  workspaceId: string;
  authToken: string;
  spaceId: string;
  entries: ReadonlyArray<CollaboratorItem>;
}): Promise<CollaboratorSnapshot> {
  const path = `/v1/knowledge/spaces/${encodeURIComponent(input.spaceId)}/collaborators`;
  const current = await responseJson<CollaboratorSnapshot>(
    await fetch(`${input.baseUrl}${path}?limit=200`, {
      headers: apiHeaders({
        authToken: input.authToken,
        workspaceId: input.workspaceId,
      }),
    }),
  );
  const items = new Map(
    current.items.map(
      (item) =>
        [
          `${item.subjectType}:${item.subjectId}`,
          {
            subjectType: item.subjectType,
            subjectId: item.subjectId,
            permission: item.permission,
          },
        ] as const,
    ),
  );
  for (const entry of input.entries) items.set(`${entry.subjectType}:${entry.subjectId}`, entry);
  return responseJson<CollaboratorSnapshot>(
    await fetch(`${input.baseUrl}${path}`, {
      method: 'PUT',
      headers: {
        ...apiHeaders({
          authToken: input.authToken,
          workspaceId: input.workspaceId,
          idempotencyKey: `collaborators-${randomUUID()}`,
        }),
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        collaborators: [...items.values()],
        expectedPermissionRevision: current.permissionRevision,
      }),
    }),
  );
}
