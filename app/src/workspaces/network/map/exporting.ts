/**
 * Browser side of map export: file downloads, SVG → PNG rasterizing and large-format printing.
 * All of it happens locally (blob URLs and a same-origin iframe); nothing is uploaded.
 */

export function download(filename: string, data: Blob | string, mime = 'text/plain'): void {
  const blob = typeof data === 'string' ? new Blob([data], { type: `${mime};charset=utf-8` }) : data;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Rasterize a standalone SVG at `scale`× (2 = crisp on retina and in documents). */
export async function svgToPng(svg: string, scale = 2): Promise<Blob> {
  const w = Number(/width="(\d+(?:\.\d+)?)"/.exec(svg)?.[1] ?? 1000);
  const h = Number(/height="(\d+(?:\.\d+)?)"/.exec(svg)?.[1] ?? 800);
  // Browsers cap canvas size; shrink the scale for very large maps instead of failing.
  const s = Math.max(0.25, Math.min(scale, 16000 / Math.max(w, h)));
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(w * s);
    canvas.height = Math.ceil(h * s);
    const ctx = canvas.getContext('2d')!;
    ctx.scale(s, s);
    ctx.drawImage(img, 0, 0, w, h);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG export failed'))), 'image/png'),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}

export const PAPER_SIZES = {
  A3: '420mm 297mm',
  A2: '594mm 420mm',
  A1: '841mm 594mm',
  A0: '1189mm 841mm',
  Tabloid: '17in 11in',
  'ARCH D': '36in 24in',
  'ARCH E': '48in 36in',
} as const;
export type PaperSize = keyof typeof PAPER_SIZES;

/** Print the SVG on one large landscape sheet via a hidden same-origin iframe. */
export function printSvg(svg: string, title: string, paper: PaperSize): void {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  const esc = title.replace(/[<&]/g, (c) => (c === '<' ? '&lt;' : '&amp;'));
  doc.open();
  doc.write(
    `<!doctype html><html><head><title>${esc}</title><style>` +
      `@page{size:${PAPER_SIZES[paper]};margin:10mm}html,body{margin:0;height:100%}` +
      `svg{width:100%;height:100%;display:block}</style></head><body>${svg}</body></html>`,
  );
  doc.close();
  const win = frame.contentWindow!;
  const cleanup = () => setTimeout(() => frame.remove(), 500);
  win.addEventListener('afterprint', cleanup);
  setTimeout(() => {
    win.focus();
    win.print();
  }, 50);
  // Fallback for browsers that don't fire afterprint for iframes.
  setTimeout(cleanup, 60_000);
}

export const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'map';
