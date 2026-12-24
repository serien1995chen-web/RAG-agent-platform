import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../..');
const page = readFileSync(resolve(root, 'src/pages/skills/index.tsx'), 'utf8');
const styles = readFileSync(resolve(root, 'src/styles/skills.module.css'), 'utf8');

describe('skill management UI contract', () => {
  it('uses one compact card with more-before-switch controls and no footer actions', () => {
    const start = page.indexOf('function ManagedCard');
    const card = page.slice(start, page.indexOf('export default', start));
    expect(card.indexOf('更多操作')).toBeGreaterThan(-1);
    expect(card).toContain('${card.name}更多操作');
    expect(card).toContain('role="switch"');
    expect(card.indexOf('role="switch"')).toBeGreaterThan(card.indexOf('更多操作'));
    expect(card).not.toContain('managedFooter');
    expect(card.indexOf('在对话中使用')).toBeGreaterThan(-1);
    expect(card.indexOf('删除')).toBeGreaterThan(card.indexOf('在对话中使用'));
  });

  it('removes the add tab while keeping add and upload on the market page', () => {
    expect(page).not.toContain("['add', '添加']");
    expect(page).toContain("['personal', '个人技能']");
    expect(page).toContain("router.query.tab === 'add'");
    expect(page).toContain('添加技能');
    expect(page).toContain('上传技能');
  });

  it('opens Markdown and ZIP selection from the whole upload box while retaining drag upload', () => {
    expect(page).not.toContain('chooseOpen');
    expect(page).not.toContain('chooseMenu');
    expect(page).not.toContain('folderInput');
    expect(page).not.toContain('webkitdirectory');
    expect(page).not.toContain('选择文件 / ZIP');
    expect(page).not.toContain('选择技能文件夹');
    expect(page).toContain('onClick={openFilePicker}');
    expect(page).toContain('role="button"');
    expect(page).toContain('tabIndex={0}');
    expect(page).toContain("endsWith('.zip')");
    expect(page).toContain("input.value = ''");
    expect(styles).toContain('.sliderTrack::after');
  });

  it('uses the initial market grid for all managed skill lists', () => {
    expect(page.match(/className=\{styles\.marketGrid\}/g)?.length).toBeGreaterThanOrEqual(3);
    expect(page).not.toContain('managedGrid');
    expect(styles).not.toContain('managedGrid');
    expect(styles).toContain('grid-template-columns: repeat(3, minmax(0, 1fr))');
  });
});
