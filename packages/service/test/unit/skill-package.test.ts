import { describe, expect, it } from 'vitest';
import {
  SkillRepositoryError,
  validateSkillPackage,
} from '../../src/modules/skills/skill.repository';

function file(path: string, content: string) {
  return { path, contentBase64: Buffer.from(content).toString('base64') };
}

const markdown = [
  '---',
  'name: weekly-report',
  'description: Build a concise weekly report from verified updates.',
  '---',
  '',
  '# Weekly report',
].join('\n');

describe('skill package validation', () => {
  it('normalizes one root skill and computes a stable content digest', () => {
    const first = validateSkillPackage([
      file('SKILL.md', markdown),
      file('references/checklist.md', 'Verify every action item.'),
    ]);
    const second = validateSkillPackage([
      file('references/checklist.md', 'Verify every action item.'),
      file('./SKILL.md', markdown),
    ]);
    expect(first.slug).toBe('weekly-report');
    expect(first.description).toContain('weekly report');
    expect(first.digest).toMatch(/^[a-f0-9]{64}$/u);
    expect(second.digest).toBe(first.digest);
  });

  it('rejects missing descriptions, traversal, and multiple root skills', () => {
    expect(() =>
      validateSkillPackage([
        file('SKILL.md', '---\nname: missing-description\n---\n# No description'),
      ]),
    ).toThrow(SkillRepositoryError);
    expect(() =>
      validateSkillPackage([file('SKILL.md', markdown), file('../secret.txt', 'not allowed')]),
    ).toThrow('非法或重复路径');
    expect(() =>
      validateSkillPackage([file('SKILL.md', markdown), file('another-skill/SKILL.md', markdown)]),
    ).toThrow('一次只能上传一个根技能');
  });
});
