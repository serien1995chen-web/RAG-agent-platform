import { describe, expect, it } from 'vitest';
import { resolveSourceParseDescriptor } from '../../src/runtime/source-parse-descriptor';

describe('source parse descriptor', () => {
  it('parses URL sources as HTML using the saved selector and origin', () => {
    expect(
      resolveSourceParseDescriptor({
        kind: 'url',
        name: 'FastGPT 官方文档 - 没有文件扩展名',
        mimeType: 'text/html; charset=utf-8',
        metadata: {
          originalUrl: 'https://doc.fastgpt.cn/',
          selector: 'main',
        },
      }),
    ).toEqual({
      extension: 'html',
      selector: 'main',
      baseUrl: 'https://doc.fastgpt.cn/',
    });
  });

  it('keeps plain-text URL sources as text', () => {
    expect(
      resolveSourceParseDescriptor({
        kind: 'url',
        name: 'plain text source',
        mimeType: 'text/plain',
        metadata: { originalUrl: 'https://example.test/readme' },
      }),
    ).toEqual({
      extension: 'txt',
      baseUrl: 'https://example.test/readme',
    });
  });

  it('uses the filename extension for regular files', () => {
    expect(
      resolveSourceParseDescriptor({
        kind: 'file',
        name: 'guide.MD',
        mimeType: 'text/markdown',
      }),
    ).toEqual({ extension: 'md' });
  });
});
