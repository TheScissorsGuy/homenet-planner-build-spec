/**
 * Trace images: an uploaded floor plan scan (image, or page 1 of a PDF rendered to PNG locally with
 * the bundled pdf.js; nothing leaves the browser except the upload to this server).
 */
import { useEffect, useState } from 'react';

/** Natural pixel size of an image URL (null until it loads). */
export function useImageSize(href: string | null): { w: number; h: number } | null {
  const [size, setSize] = useState<{ href: string; w: number; h: number } | null>(null);
  useEffect(() => {
    if (!href) return;
    let live = true;
    const img = new Image();
    img.onload = () => live && setSize({ href, w: img.naturalWidth, h: img.naturalHeight });
    img.src = href;
    return () => {
      live = false;
    };
  }, [href]);
  return size && size.href === href ? { w: size.w, h: size.h } : null;
}

/** Render the first page of a PDF to a PNG file (at ~150 dpi, capped at 6000 px). */
export async function pdfFirstPageToPng(file: File): Promise<File> {
  const pdfjs = await import('pdfjs-dist');
  const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  // No cMapUrl/standardFontDataUrl/wasmUrl: pdf.js then downloads nothing and falls back to system fonts.
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), useSystemFonts: true });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(150 / 72, 6000 / Math.max(base.width, base.height));
    const vp = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(vp.width);
    canvas.height = Math.ceil(vp.height);
    await page.render({ canvas, viewport: vp, background: '#ffffff' }).promise;
    const blob = await new Promise<Blob>((res, rej) =>
      canvas.toBlob((b) => (b ? res(b) : rej(new Error('Could not render the PDF'))), 'image/png'),
    );
    return new File([blob], file.name.replace(/\.pdf$/i, '') + '.png', { type: 'image/png' });
  } finally {
    await task.destroy();
  }
}

/**
 * Pixels per metre after calibration: the user marked two points `measuredMm` apart in plan space
 * (at the current scale) and says they are really `realMm` apart.
 */
export const calibratedScale = (currentPxPerM: number, measuredMm: number, realMm: number): number =>
  (currentPxPerM * measuredMm) / realMm;
