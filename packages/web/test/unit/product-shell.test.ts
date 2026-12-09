import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { isEmbeddedFrame, ProductAppShell } from '../../src/product/shell';

describe('knowledge product shell', () => {
  it('treats only a distinct parent window as an embedded iframe', () => {
    const page = {};
    expect(isEmbeddedFrame(page, page)).toBe(false);
    expect(isEmbeddedFrame(page, {})).toBe(true);
  });

  it('hides repeated product navigation and headers only in an embedded shell', () => {
    const render = (embedded: boolean) =>
      renderToStaticMarkup(
        createElement(
          ProductAppShell,
          { embedded, title: '知识库' },
          createElement('div', { 'data-testid': 'content' }, 'workspace'),
        ),
      );

    const embedded = render(true);
    expect(embedded).toContain('kb2-shell--embedded');
    expect(embedded).not.toContain('kb2-rail');
    expect(embedded).not.toContain('kb2-mobile-header');

    const standalone = render(false);
    expect(standalone).not.toContain('kb2-shell--embedded');
    expect(standalone).toContain('kb2-rail');
    expect(standalone).toContain('kb2-mobile-header');
  });
});
