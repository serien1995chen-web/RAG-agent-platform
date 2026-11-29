export interface SourceParseDescriptor {
  extension: string;
  selector?: string;
  baseUrl?: string;
}

/**
 * URL sources are stored under their page title rather than a filename with an
 * extension. Resolve their parser input from the persisted source metadata so
 * dry-run previews and background parsing use the same HTML semantics.
 */
export function resolveSourceParseDescriptor(input: {
  kind?: unknown;
  name: string;
  mimeType: string;
  metadata?: Record<string, unknown>;
}): SourceParseDescriptor {
  const originalUrl =
    typeof input.metadata?.originalUrl === 'string' ? input.metadata.originalUrl : undefined;
  const selector =
    typeof input.metadata?.selector === 'string' ? input.metadata.selector : undefined;
  const isUrlSource = input.kind === 'url' || originalUrl !== undefined;

  if (isUrlSource) {
    const mimeType = input.mimeType.toLowerCase().split(';', 1)[0]?.trim();
    return {
      extension: mimeType === 'text/plain' ? 'txt' : 'html',
      ...(selector !== undefined ? { selector } : {}),
      ...(originalUrl !== undefined ? { baseUrl: originalUrl } : {}),
    };
  }

  return {
    extension: input.name.includes('.') ? input.name.split('.').at(-1)!.toLowerCase() : 'txt',
  };
}
