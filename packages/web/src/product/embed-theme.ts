'use client';

import { useEffect } from 'react';

export const EMBED_READY_MESSAGE = 'dsh:knowledge-console-ready';
export const EMBED_THEME_MESSAGE = 'dsh:knowledge-theme';
export const EMBED_TEAM_SWITCH_REQUEST = 'dsh:knowledge-team-switch-request';
export const EMBED_TEAM_SWITCH_RESULT = 'dsh:knowledge-team-switch-result';

const COLOR_TOKENS = [
  'primary',
  'primaryHover',
  'onPrimary',
  'accent',
  'canvas',
  'page',
  'surface',
  'surfaceMuted',
  'lineSoft',
  'line',
  'lineStrong',
  'ink',
  'text',
  'muted',
  'disabled',
  'successBg',
  'successBorder',
  'success',
  'warningBg',
  'warningBorder',
  'warning',
  'dangerBg',
  'dangerBorder',
  'danger',
  'infoBg',
  'infoBorder',
  'info',
  'purpleBg',
  'purpleBorder',
  'purple',
  'focusRing',
] as const;

type ColorToken = (typeof COLOR_TOKENS)[number];

const COLOR_VARIABLES: Record<ColorToken, string> = {
  primary: '--kb2-primary',
  primaryHover: '--kb2-primary-hover',
  onPrimary: '--kb2-on-primary',
  accent: '--kb2-accent',
  canvas: '--kb2-canvas',
  page: '--kb2-page',
  surface: '--kb2-surface',
  surfaceMuted: '--kb2-surface-muted',
  lineSoft: '--kb2-line-soft',
  line: '--kb2-line',
  lineStrong: '--kb2-line-strong',
  ink: '--kb2-ink',
  text: '--kb2-text',
  muted: '--kb2-muted',
  disabled: '--kb2-disabled',
  successBg: '--kb2-success-bg',
  successBorder: '--kb2-success-border',
  success: '--kb2-success',
  warningBg: '--kb2-warning-bg',
  warningBorder: '--kb2-warning-border',
  warning: '--kb2-warning',
  dangerBg: '--kb2-danger-bg',
  dangerBorder: '--kb2-danger-border',
  danger: '--kb2-danger',
  infoBg: '--kb2-info-bg',
  infoBorder: '--kb2-info-border',
  info: '--kb2-info',
  purpleBg: '--kb2-purple-bg',
  purpleBorder: '--kb2-purple-border',
  purple: '--kb2-purple',
  focusRing: '--kb2-focus-ring',
};

interface EmbedThemeMessage {
  type: typeof EMBED_THEME_MESSAGE;
  version: 1;
  colorScheme: 'light' | 'dark';
  colors: Partial<Record<ColorToken, string>>;
  fontFamily?: string;
  fontSize?: number;
  fontLineHeight?: string;
}

interface TeamSwitchResult {
  type: typeof EMBED_TEAM_SWITCH_RESULT;
  version: 1;
  requestId: string;
  ok: boolean;
}

interface PendingTeamSwitch {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const pendingTeamSwitches = new Map<string, PendingTeamSwitch>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function embedParentOrigin(): string {
  const configured = new URLSearchParams(window.location.search).get('embedOrigin');
  if (configured) {
    try {
      const url = new URL(configured);
      if (url.protocol === 'http:' || url.protocol === 'https:') return url.origin;
    } catch {
      // Ignore an invalid hint and fall back to the browser referrer.
    }
  }
  try {
    const referrer = new URL(document.referrer);
    if (referrer.protocol === 'http:' || referrer.protocol === 'https:') {
      return referrer.origin;
    }
  } catch {
    // A no-referrer launch has no stable parent origin in the document.
  }
  return '*';
}

function fromEmbedParent(event: MessageEvent<unknown>): boolean {
  if (event.source !== window.parent) return false;
  const expected = embedParentOrigin();
  return expected === '*' || event.origin === expected;
}

function isTeamSwitchResult(value: unknown): value is TeamSwitchResult {
  return (
    isRecord(value) &&
    value.type === EMBED_TEAM_SWITCH_RESULT &&
    value.version === 1 &&
    typeof value.requestId === 'string' &&
    typeof value.ok === 'boolean'
  );
}

function safeColor(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 160) return null;
  if (!CSS.supports('color', value)) return null;
  return value;
}

function safeFontFamily(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 500) return null;
  if (/[;{}<>\n\r]|url\s*\(/iu.test(value)) return null;
  return value.trim() || null;
}

function safeLineHeight(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 40) return null;
  if (!CSS.supports('line-height', value)) return null;
  return value;
}

function isThemeMessage(value: unknown): value is EmbedThemeMessage {
  if (!isRecord(value)) return false;
  return (
    value.type === EMBED_THEME_MESSAGE &&
    value.version === 1 &&
    (value.colorScheme === 'light' || value.colorScheme === 'dark') &&
    isRecord(value.colors)
  );
}

function applyTheme(message: EmbedThemeMessage): void {
  const root = document.documentElement;
  for (const token of COLOR_TOKENS) {
    const color = safeColor(message.colors[token]);
    if (color) root.style.setProperty(COLOR_VARIABLES[token], color);
  }
  const fontFamily = safeFontFamily(message.fontFamily);
  if (fontFamily) root.style.setProperty('--kb2-font-family', fontFamily);
  const lineHeight = safeLineHeight(message.fontLineHeight);
  if (lineHeight) root.style.setProperty('--kb2-line-height', lineHeight);
  if (
    typeof message.fontSize === 'number' &&
    Number.isFinite(message.fontSize) &&
    message.fontSize >= 10 &&
    message.fontSize <= 22
  ) {
    root.style.setProperty('--kb2-font-size', `${message.fontSize}px`);
  }
  root.dataset.kbTheme = message.colorScheme;
  root.style.colorScheme = message.colorScheme;
}

/** Receive the validated Harness iframe theme and announce application readiness. */
export function useEmbeddedThemeBridge(): void {
  useEffect(() => {
    if (window.parent === window) return;
    const onMessage = (event: MessageEvent<unknown>) => {
      if (!fromEmbedParent(event)) return;
      if (isThemeMessage(event.data)) {
        applyTheme(event.data);
        return;
      }
      if (!isTeamSwitchResult(event.data)) return;
      const pending = pendingTeamSwitches.get(event.data.requestId);
      if (!pending) return;
      clearTimeout(pending.timer);
      pendingTeamSwitches.delete(event.data.requestId);
      if (event.data.ok) pending.resolve();
      else pending.reject(new Error('team-switch-failed'));
    };
    window.addEventListener('message', onMessage);
    window.parent.postMessage({ type: EMBED_READY_MESSAGE, version: 1 }, embedParentOrigin());
    return () => window.removeEventListener('message', onMessage);
  }, []);
}

/** Request a new, Host-issued team ticket and wait for its acknowledgement. */
export function requestEmbeddedTeamSwitch(teamId: string): Promise<void> {
  if (window.parent === window) {
    return Promise.reject(new Error('team-switch-requires-host'));
  }
  if (!/^[A-Za-z0-9_.:-]{1,128}$/u.test(teamId)) {
    return Promise.reject(new Error('team-switch-invalid-team'));
  }
  const requestId =
    globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingTeamSwitches.delete(requestId);
      reject(new Error('team-switch-timeout'));
    }, 10_000);
    pendingTeamSwitches.set(requestId, { resolve, reject, timer });
    window.parent.postMessage(
      {
        type: EMBED_TEAM_SWITCH_REQUEST,
        version: 1,
        requestId,
        teamId,
      },
      embedParentOrigin(),
    );
  });
}
