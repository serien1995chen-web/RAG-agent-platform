// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_DEPARTMENT_LOGO_SOURCE_BYTES,
  compressDepartmentLogo,
} from '../../src/product/department-logo';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('department logo compression', () => {
  it('rejects unsupported image formats before decoding', async () => {
    await expect(
      compressDepartmentLogo(new File(['gif'], 'logo.gif', { type: 'image/gif' })),
    ).rejects.toThrow('仅支持 PNG、JPEG 或 WebP 图片');
  });

  it('rejects source files above the configured limit', async () => {
    const file = new File([new Uint8Array(MAX_DEPARTMENT_LOGO_SOURCE_BYTES + 1)], 'large.png', {
      type: 'image/png',
    });
    await expect(compressDepartmentLogo(file)).rejects.toThrow('图片不能超过 5 MB');
  });

  it('center-crops into a bounded WebP data URL', async () => {
    const close = vi.fn();
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn().mockResolvedValue({ width: 400, height: 200, close }),
    );
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      fillStyle: '',
      fillRect: vi.fn(),
      drawImage,
    } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
      'data:image/webp;base64,compressed',
    );

    await expect(
      compressDepartmentLogo(new File(['png'], 'logo.png', { type: 'image/png' })),
    ).resolves.toBe('data:image/webp;base64,compressed');
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), -128, 0, 512, 256);
    expect(close).toHaveBeenCalledOnce();
  });
});
