/**
 * Cable label sheets: one wrap-around label per cable end (so each cable gets two), laid out on a
 * Letter or A4 page as an SVG, then printed through a hidden iframe or saved as a file.
 */
import type { CableRow } from '@homenet/shared';

export const LABEL_SHEETS = {
  letter: { name: 'Letter', page: '8.5in 11in', w: 215.9, h: 279.4 },
  a4: { name: 'A4', page: '210mm 297mm', w: 210, h: 297 },
} as const;
export type LabelSheet = keyof typeof LABEL_SHEETS;

const LABEL_W = 60; // mm
const LABEL_H = 22;
const MARGIN = 10;
const GAP = 4;

const esc = (s: string) =>
  s.replace(/[<&>"]/g, (c) => ({ '<': '&lt;', '&': '&amp;', '>': '&gt;', '"': '&quot;' })[c]!);
const endText = (e: CableRow['a']) =>
  `${e.deviceName} ${e.interfaceName}${e.roomName ? ` · ${e.roomName}` : ''}`;

/** Labels for these cables: for each, one label for the A end and one for the B end. */
export function labelEntries(rows: CableRow[]) {
  return rows.flatMap((r) => {
    const title = r.link.label?.trim() || '(no label)';
    return [
      { title, here: endText(r.a), there: endText(r.b) },
      { title, here: endText(r.b), there: endText(r.a) },
    ];
  });
}

/** One SVG per page, in millimetres. */
export function labelPages(rows: CableRow[], sheet: LabelSheet): string[] {
  const s = LABEL_SHEETS[sheet];
  const cols = Math.floor((s.w - 2 * MARGIN + GAP) / (LABEL_W + GAP));
  const perCol = Math.floor((s.h - 2 * MARGIN + GAP) / (LABEL_H + GAP));
  const perPage = cols * perCol;
  const entries = labelEntries(rows);
  const pages: string[] = [];
  for (let p = 0; p * perPage < entries.length; p++) {
    const body = entries
      .slice(p * perPage, (p + 1) * perPage)
      .map((e, i) => {
        const x = MARGIN + (i % cols) * (LABEL_W + GAP);
        const y = MARGIN + Math.floor(i / cols) * (LABEL_H + GAP);
        return (
          `<g transform="translate(${x} ${y})">` +
          `<rect width="${LABEL_W}" height="${LABEL_H}" rx="1.5" fill="#fff" stroke="#999" stroke-width="0.2" stroke-dasharray="1 1"/>` +
          `<text x="3" y="8" font-size="6" font-weight="700">${esc(e.title)}</text>` +
          `<text x="3" y="13.5" font-size="2.8">${esc(e.here)}</text>` +
          `<text x="3" y="18" font-size="2.6" fill="#555">→ ${esc(e.there)}</text></g>`
        );
      })
      .join('');
    pages.push(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${s.w}mm" height="${s.h}mm" viewBox="0 0 ${s.w} ${s.h}" font-family="Inter, system-ui, sans-serif">${body}</svg>`,
    );
  }
  return pages;
}

export function printLabels(rows: CableRow[], sheet: LabelSheet): void {
  const s = LABEL_SHEETS[sheet];
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open();
  doc.write(
    `<!doctype html><html><head><title>Cable labels</title><style>@page{size:${s.page};margin:0}` +
      `html,body{margin:0}svg{display:block;page-break-after:always}</style></head><body>` +
      labelPages(rows, sheet).join('') +
      `</body></html>`,
  );
  doc.close();
  const win = frame.contentWindow!;
  const cleanup = () => setTimeout(() => frame.remove(), 500);
  win.addEventListener('afterprint', cleanup);
  setTimeout(() => {
    win.focus();
    win.print();
  }, 50);
  setTimeout(cleanup, 60_000);
}
