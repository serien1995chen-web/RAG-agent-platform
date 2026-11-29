const trimmed = (field) => ({
  $trim: { input: { $ifNull: [`$${field}`, ''] } },
});

export const ORDINARY_ANSWER_REPAIR_CONFIRMATION = 'REPAIR_ORDINARY_SEGMENT_ANSWERS';

export function maskIdentifier(value) {
  const text = String(value ?? '');
  return text.length <= 6 ? '***' : `***${text.slice(-6)}`;
}

export function repairCandidateFilter(extra = {}) {
  return {
    deletedAt: null,
    ...extra,
    $expr: {
      $and: [
        { $ne: [trimmed('question'), ''] },
        { $eq: [trimmed('question'), trimmed('answer')] },
        { $eq: [trimmed('answer'), trimmed('content')] },
      ],
    },
  };
}

export function repairHistoryEntry(segment, changedAt = new Date()) {
  return {
    version: Number(segment.version),
    question: String(segment.question ?? ''),
    answer: String(segment.answer ?? ''),
    changedAt,
    changedByMemberId: 'system:ordinary-segment-answer-repair-v1',
    operation: 'segment.answer.repair',
    indexes: Array.isArray(segment.indexes) ? segment.indexes : [],
  };
}

export function normalizeRepairMongoUri(value) {
  const parsed = new URL(value);
  if (
    ['127.0.0.1', '::1', 'localhost'].includes(parsed.hostname) &&
    !parsed.searchParams.has('directConnection')
  ) {
    parsed.searchParams.set('directConnection', 'true');
  }
  return parsed.toString();
}

export function parseEnvFileContent(content) {
  const values = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const separator = line.indexOf('=');
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key) values[key] = value;
  }
  return values;
}
