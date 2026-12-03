import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  RUNTIME_ROUTE_REGISTRY,
  TARGET_CONTRACT_COUNTS,
  validateRouteRegistry,
} from '../../packages/contracts/src/openapi/route-registry';

const root = join(import.meta.dirname, '../..');
const openapi = JSON.parse(
  readFileSync(join(root, 'packages/contracts/openapi/openapi.json'), 'utf8'),
) as {
  paths: Record<string, Record<string, { operationId?: string }>>;
  components: { schemas: Record<string, unknown> };
};

describe('source training interaction contract', () => {
  it('exposes training detail, source errors, dataset groups and retry', () => {
    expect(
      openapi.paths['/v1/knowledge/sources/{sourceId}/training-detail']?.get?.operationId,
    ).toBe('API-SOURCE-TRAINING-DETAIL');
    expect(
      openapi.paths['/v1/knowledge/sources/{sourceId}/training-errors']?.get?.operationId,
    ).toBe('API-SOURCE-TRAINING-ERRORS');
    expect(
      openapi.paths['/v1/knowledge/sources/{sourceId}/training-errors/retry']?.post?.operationId,
    ).toBe('API-SOURCE-TRAINING-RETRY');
    expect(openapi.paths['/v1/knowledge/spaces/{spaceId}/training-errors']?.get?.operationId).toBe(
      'API-SPACE-TRAINING-ERRORS',
    );
    const runtimeIds = new Set(RUNTIME_ROUTE_REGISTRY.map((route) => route.operationId));
    for (const operationId of [
      'API-SOURCE-TRAINING-DETAIL',
      'API-SOURCE-TRAINING-ERRORS',
      'API-SOURCE-TRAINING-RETRY',
      'API-SPACE-TRAINING-ERRORS',
    ]) {
      expect(runtimeIds.has(operationId), operationId).toBe(true);
    }
  });

  it('defines semantic stages and chunk-level error fields without a new collection', () => {
    expect(openapi.components.schemas.TrainingDetail).toBeDefined();
    expect(openapi.components.schemas.TrainingError).toBeDefined();
    expect(openapi.components.schemas.TrainingErrorGroup).toBeDefined();
    expect(openapi.components.schemas.TrainingRetryRequest).toBeDefined();
    expect(TARGET_CONTRACT_COUNTS).toEqual({
      paths: 103,
      operations: 132,
      schemas: 161,
      parameters: 8,
    });
    expect(validateRouteRegistry()).toEqual([]);
  });
});
