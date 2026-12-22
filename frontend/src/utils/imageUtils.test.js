import { compressImage, compressReceiptImage } from './imageUtils';

describe('imageUtils compression', () => {
  const originalImage = global.Image;
  const originalCreateElement = document.createElement.bind(document);
  let lastCanvas;
  let lastCtx;
  let imageBehavior;

  beforeEach(() => {
    global.URL.createObjectURL = jest.fn(() => 'blob:img-test');
    global.URL.revokeObjectURL = jest.fn();
    imageBehavior = { mode: 'load', width: 2000, height: 1000 };
    lastCtx = {
      fillStyle: '',
      fillRect: jest.fn(),
      drawImage: jest.fn(),
    };
    lastCanvas = {
      width: 0,
      height: 0,
      recordedSize: null,
      getContext: jest.fn(() => lastCtx),
      toDataURL: jest.fn((mime, quality) => {
        lastCanvas.recordedSize = { width: lastCanvas.width, height: lastCanvas.height, mime, quality };
        return 'data:image/jpeg;base64,/9j/test';
      }),
    };
    jest.spyOn(document, 'createElement').mockImplementation((tag) => {
      if (tag === 'canvas') return lastCanvas;
      return originalCreateElement(tag);
    });
    global.Image = class {
      set src(val) {
        this._src = val;
        setTimeout(() => {
          if (imageBehavior.mode === 'load') {
            this.width = imageBehavior.width;
            this.height = imageBehavior.height;
            this.onload?.();
          } else {
            this.onerror?.();
          }
        }, 0);
      }
    };
  });

  afterEach(() => {
    global.Image = originalImage;
    jest.restoreAllMocks();
  });

  test('compressReceiptImage scales down by batch tier, paints white background, and resets canvas', async () => {
    const file = new File(['x'], 'r.png', { type: 'image/png' });
    const out1 = await compressReceiptImage(file, 2);
    expect(out1).toBe('data:image/jpeg;base64,/9j/test');
    expect(lastCanvas.recordedSize).toEqual({ width: 1600, height: 800, mime: 'image/jpeg', quality: 0.85 });
    expect(lastCtx.fillStyle).toBe('#ffffff');
    expect(lastCtx.fillRect).toHaveBeenCalledWith(0, 0, 1600, 800);
    expect(lastCanvas.width).toBe(0);
    expect(lastCanvas.height).toBe(0);

    await compressReceiptImage(file, 5);
    expect(lastCanvas.recordedSize).toEqual({ width: 1400, height: 700, mime: 'image/jpeg', quality: 0.8 });

    await compressReceiptImage(file, 9);
    expect(lastCanvas.recordedSize).toEqual({ width: 1200, height: 600, mime: 'image/jpeg', quality: 0.78 });
  });

  test('rejects cleanly when toDataURL throws, dimensions are zero, or image fails to decode', async () => {
    const file = new File(['x'], 'bad.png', { type: 'image/png' });

    lastCanvas.toDataURL.mockImplementationOnce(() => { throw new Error('OOM'); });
    await expect(compressImage(file)).rejects.toThrow(/Could not process this image/);
    expect(lastCanvas.width).toBe(0);

    imageBehavior = { mode: 'load', width: 0, height: 0 };
    await expect(compressImage(file)).rejects.toThrow(/JPG, PNG, or WebP/);

    imageBehavior = { mode: 'error' };
    await expect(compressImage(file)).rejects.toThrow(/JPG, PNG, or WebP/);
    expect(global.URL.revokeObjectURL).toHaveBeenCalledWith('blob:img-test');
  });
});
