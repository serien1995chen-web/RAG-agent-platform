// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EMBED_READY_MESSAGE,
  EMBED_TEAM_SWITCH_REQUEST,
  EMBED_TEAM_SWITCH_RESULT,
  EMBED_THEME_MESSAGE,
  requestEmbeddedTeamSwitch,
  useEmbeddedThemeBridge,
} from '../../src/product/embed-theme';

function Bridge() {
  useEmbeddedThemeBridge();
  return <div>bridge</div>;
}

let root: Root | undefined;
const parent = { postMessage: vi.fn() };
const originalParent = Object.getOwnPropertyDescriptor(window, 'parent');

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Object.defineProperty(window, 'parent', {
    configurable: true,
    value: parent,
  });
  vi.stubGlobal('CSS', { supports: vi.fn(() => true) });
  parent.postMessage.mockReset();
  document.documentElement.removeAttribute('data-kb-theme');
  document.documentElement.removeAttribute('style');
  window.history.replaceState({}, '', '/?embedOrigin=http%3A%2F%2F127.0.0.1%3A3080');
});

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount());
    root = undefined;
  }
  if (originalParent) Object.defineProperty(window, 'parent', originalParent);
  vi.unstubAllGlobals();
});

describe('embedded knowledge theme bridge', () => {
  it('announces readiness and applies only a parent-authored semantic theme', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    await act(async () => {
      root = createRoot(host);
      root.render(<Bridge />);
    });
    expect(parent.postMessage).toHaveBeenCalledWith(
      { type: EMBED_READY_MESSAGE, version: 1 },
      'http://127.0.0.1:3080',
    );

    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: parent as never,
          data: {
            type: EMBED_THEME_MESSAGE,
            version: 1,
            colorScheme: 'dark',
            colors: {
              primary: 'rgb(10, 20, 30)',
              unknown: 'red',
            },
            fontFamily: '"Example Sans", sans-serif',
            fontSize: 15,
            fontLineHeight: '23px',
          },
          origin: 'http://127.0.0.1:3080',
        }),
      );
    });

    expect(document.documentElement.dataset.kbTheme).toBe('dark');
    expect(document.documentElement.style.getPropertyValue('--kb2-primary')).toBe(
      'rgb(10, 20, 30)',
    );
    expect(document.documentElement.style.getPropertyValue('--kb2-font-family')).toBe(
      '"Example Sans", sans-serif',
    );
    expect(document.documentElement.style.getPropertyValue('--kb2-font-size')).toBe('15px');
    expect(document.documentElement.style.getPropertyValue('--kb2-line-height')).toBe('23px');
    expect(document.documentElement.style.getPropertyValue('--kb2-unknown')).toBe('');

    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: parent as never,
          data: {
            type: EMBED_THEME_MESSAGE,
            version: 1,
            colorScheme: 'light',
            colors: { primary: 'rgb(255, 0, 0)' },
          },
          origin: 'http://wrong.example.test',
        }),
      );
    });
    expect(document.documentElement.dataset.kbTheme).toBe('dark');
    expect(document.documentElement.style.getPropertyValue('--kb2-primary')).toBe(
      'rgb(10, 20, 30)',
    );
  });

  it('requests a host-issued team ticket and accepts only a parent-authored result', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    await act(async () => {
      root = createRoot(host);
      root.render(<Bridge />);
    });
    parent.postMessage.mockClear();
    let settled: 'resolved' | 'rejected' | undefined;
    let switching: Promise<void> | undefined;
    await act(async () => {
      switching = requestEmbeddedTeamSwitch('team-b').then(
        () => {
          settled = 'resolved';
        },
        () => {
          settled = 'rejected';
        },
      );
    });
    expect(parent.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: EMBED_TEAM_SWITCH_REQUEST,
        version: 1,
        teamId: 'team-b',
      }),
      'http://127.0.0.1:3080',
    );
    const request = parent.postMessage.mock.calls[0]?.[0] as { requestId: string };
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: parent as never,
          origin: 'http://127.0.0.1:3080',
          data: {
            type: EMBED_TEAM_SWITCH_RESULT,
            version: 1,
            requestId: request.requestId,
            ok: true,
          },
        }),
      );
    });
    await act(async () => {
      await switching;
    });
    expect(settled).toBe('resolved');
  });
});
