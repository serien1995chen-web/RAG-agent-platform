import { validateSkillPackage } from '@kb/service';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { filesFromArchive } from '../../src/pages/api/v1/skills/[...path]';

async function archiveBase64(files: Record<string, string>): Promise<string> {
  const archive = new JSZip();
  for (const [path, content] of Object.entries(files)) archive.file(path, content);
  return archive.generateAsync({ type: 'base64' });
}

describe('skill archive upload', () => {
  it('removes one common root folder before the shared package validator runs', async () => {
    const archive = await archiveBase64({
      'weekly-report/SKILL.md': [
        '---',
        'name: weekly-report',
        'description: Build a weekly report from verified updates.',
        '---',
      ].join('\n'),
      'weekly-report/references/checklist.md': 'Verify actions.',
    });
    const files = await filesFromArchive(archive);
    const skill = validateSkillPackage(files);
    expect(skill.slug).toBe('weekly-report');
    expect(skill.files.map((file) => file.path)).toEqual(['SKILL.md', 'references/checklist.md']);
  });

  it('still rejects a nested second skill after server-side extraction', async () => {
    const archive = await archiveBase64({
      'SKILL.md': '---\nname: unsafe\ndescription: Unsafe package.\n---',
      'nested/SKILL.md': '---\nname: nested\ndescription: Second package.\n---',
    });
    const files = await filesFromArchive(archive);
    expect(() => validateSkillPackage(files)).toThrow('一次只能上传一个根技能');
  });
});
