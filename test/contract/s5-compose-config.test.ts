import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..', '..');
const compose = readFileSync(join(root, 'deploy', 'docker-compose.yml'), 'utf8');

function serviceBlock(name: string): string {
  const marker = `\n  ${name}:\n`;
  const start = compose.indexOf(marker);
  if (start < 0) return '';
  const next = compose.slice(start + marker.length).search(/\n {2}[a-zA-Z0-9_-]+:\n/);
  return next < 0 ? compose.slice(start) : compose.slice(start, start + marker.length + next);
}

describe('LiteLLM Compose contract', () => {
  it('removes the old AIProxy service and its database', () => {
    expect(serviceBlock('aiproxy')).toBe('');
    expect(serviceBlock('aiproxy-postgres')).toBe('');
    expect(serviceBlock('aiproxy-init')).toBe('');
    expect(compose).not.toContain('AIPROXY_');
    expect(compose).not.toContain('aiproxy-pg-data');
  });

  it('connects only model-calling services to the private gateway network', () => {
    for (const name of ['app', 'worker']) {
      const block = serviceBlock(name);
      expect(block).toContain('model-gateway');
      expect(block).toContain(
        './config/litellm-knowledge-models.json:/app/knowledge-model-catalog.json:ro',
      );
    }
    expect(compose).toContain('name: model-gateway');
    expect(compose).toContain('external: true');
  });

  it('passes only server-side LiteLLM configuration to app and worker', () => {
    for (const name of ['app', 'worker']) {
      expect(serviceBlock(name)).toContain('*knowledge-environment');
    }
    for (const key of [
      'KB_EXTERNAL_MODEL_MODE',
      'LITELLM_BASE_URL',
      'LITELLM_API_KEY_REF',
      'KB_MODEL_CATALOG_FILE',
    ]) {
      expect(compose).toContain(key);
    }
    expect(compose).toContain(
      'LITELLM_API_KEY_REF: ${LITELLM_API_KEY_REF:-env:LITELLM_KNOWLEDGE_API_KEY}',
    );
    expect(compose).not.toMatch(/LITELLM_KNOWLEDGE_API_KEY:\s+sk-/);
    expect(compose).not.toMatch(/NEXT_PUBLIC_[^\n]*LITELLM/);
  });
});
