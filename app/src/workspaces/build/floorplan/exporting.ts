/**
 * Floor plan export: renders the same drawing as the screen to a standalone SVG (light palette,
 * fitted to the floor's contents). PNG and print reuse the map's rasterizer and print helper.
 * The trace image is inlined as a data URL so the file opens anywhere.
 */
import { createElement } from 'react';
import type { UnitSystem } from '@homenet/shared';
import { PlanLayers, type TraceImage } from './PlanLayers';
import { floorBounds, type FloorView, type LayerId, type Palette } from './model';

/** Output width in px for the long side. */
const TARGET_PX = 2000;

export async function exportPlanSvg(o: {
  v: FloorView;
  palette: Palette;
  layers: ReadonlySet<LayerId>;
  units: UnitSystem;
  image: TraceImage | null;
  title: string;
}): Promise<string> {
  const { renderToStaticMarkup } = await import('react-dom/server');
  const b = floorBounds(o.v, o.layers.has('trace') ? o.image : null);
  const pad = Math.max(b.w, b.h) * 0.05;
  const box = { x: b.x - pad, y: b.y - pad, w: b.w + 2 * pad, h: b.h + 2 * pad };
  const pxPerMm = TARGET_PX / Math.max(box.w, box.h);
  const image = o.image && o.layers.has('trace') ? { ...o.image, href: await toDataUrl(o.image.href) } : null;
  const body = renderToStaticMarkup(
    createElement(PlanLayers, {
      v: o.v,
      p: o.palette,
      layers: o.layers,
      k: 1 / pxPerMm,
      units: o.units,
      image,
      clean: true,
    }),
  );
  const w = Math.round(box.w * pxPerMm);
  const h = Math.round(box.h * pxPerMm);
  const esc = o.title.replace(/[<&]/g, (c) => (c === '<' ? '&lt;' : '&amp;'));
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${w}" height="${h}" ` +
    `viewBox="${box.x} ${box.y} ${box.w} ${box.h}"><title>${esc}</title>` +
    `<rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" fill="${o.palette.bg}"/>${body}</svg>`
  );
}

async function toDataUrl(href: string): Promise<string> {
  const blob = await (await fetch(href, { credentials: 'same-origin' })).blob();
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = () => rej(r.error);
    r.readAsDataURL(blob);
  });
}
