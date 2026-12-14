'use client';

export const MAX_DEPARTMENT_LOGO_SOURCE_BYTES = 5 * 1024 * 1024;
export const MAX_DEPARTMENT_LOGO_DATA_URL_CHARS = 262_144;

const ACCEPTED_DEPARTMENT_LOGO_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const OUTPUT_SIZE = 256;

function logoError(message: string, name = 'InvalidStateError'): DOMException {
  return new DOMException(message, name);
}

function canvasDataUrl(canvas: HTMLCanvasElement, mimeType: string): string {
  return canvas.toDataURL(mimeType, 0.82);
}

async function loadImageSource(file: File): Promise<{
  source: CanvasImageSource;
  width: number;
  height: number;
  dispose: () => void;
}> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file);
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      dispose: () => bitmap.close(),
    };
  }

  const objectUrl = URL.createObjectURL(file);
  const image = new Image();
  image.src = objectUrl;
  try {
    await image.decode();
    return {
      source: image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      dispose: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (error) {
    URL.revokeObjectURL(objectUrl);
    throw error;
  }
}

/** Validate and center-crop a department logo into a bounded data URI. */
export async function compressDepartmentLogo(file: File): Promise<string> {
  if (!ACCEPTED_DEPARTMENT_LOGO_TYPES.has(file.type.toLowerCase())) {
    throw logoError('仅支持 PNG、JPEG 或 WebP 图片', 'NotSupportedError');
  }
  if (file.size <= 0) throw logoError('图片文件为空');
  if (file.size > MAX_DEPARTMENT_LOGO_SOURCE_BYTES) {
    throw logoError('图片不能超过 5 MB', 'QuotaExceededError');
  }

  const image = await loadImageSource(file);
  try {
    if (image.width <= 0 || image.height <= 0) throw logoError('无法读取图片尺寸');
    const canvas = document.createElement('canvas');
    canvas.width = OUTPUT_SIZE;
    canvas.height = OUTPUT_SIZE;
    const context = canvas.getContext('2d');
    if (!context) throw logoError('当前浏览器无法处理图片', 'NotSupportedError');

    const scale = Math.max(OUTPUT_SIZE / image.width, OUTPUT_SIZE / image.height);
    const width = image.width * scale;
    const height = image.height * scale;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, OUTPUT_SIZE, OUTPUT_SIZE);
    context.drawImage(
      image.source,
      (OUTPUT_SIZE - width) / 2,
      (OUTPUT_SIZE - height) / 2,
      width,
      height,
    );

    const webp = canvasDataUrl(canvas, 'image/webp');
    const result = webp.startsWith('data:image/webp;base64,')
      ? webp
      : canvasDataUrl(canvas, 'image/jpeg');
    if (result.length > MAX_DEPARTMENT_LOGO_DATA_URL_CHARS) {
      throw logoError('压缩后的图片仍然过大，请选择更小的图片', 'QuotaExceededError');
    }
    return result;
  } finally {
    image.dispose();
  }
}
