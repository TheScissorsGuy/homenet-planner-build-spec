/**
 * Optional 3D stacked-floor view (§6.4): every floor at its elevation with walls extruded to their
 * height, room floors, devices at their mount height and cable risers as vertical shafts. Plain three.js
 * (loaded only when this tab opens), rendered on demand when the camera moves or the options change.
 * Plan x → 3D x, plan y → 3D z, heights → 3D y; one unit is one metre.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { defaultMountHeight, type FloorPlan, type WallMaterial } from '@homenet/shared';
import { useApp } from '@/lib/app-state';
import { Checkbox } from '@/components/ui/input';
import { deviceLayer, PALETTES } from './model';

const M = 1 / 1000;

const WALL_COLORS: Record<WallMaterial, string> = {
  drywall: '#c9d1d9',
  wood: '#c69c6d',
  glass: '#7dd3fc',
  brick: '#c2410c',
  exterior: '#94a3b8',
  concrete: '#78716c',
  metal: '#64748b',
};

function deviceHeightMm(d: FloorPlan['devices'][number], ceilingMm: number): number {
  const h = d.mountHeightMm ?? defaultMountHeight(d.type);
  return h === 'ceiling' ? ceilingMm - 100 : h;
}

/** Builds the scene graph for the plan; returns the group and what to dispose. */
function buildScene(
  plan: FloorPlan,
  opts: { hidden: Set<string>; explodeMm: number; labels: boolean; theme: 'dark' | 'light' },
) {
  const pal = PALETTES[opts.theme];
  const group = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];
  const track = <T extends { dispose: () => void }>(x: T) => (disposables.push(x), x);
  const floors = [...plan.floors].sort((a, b) => a.level - b.level);
  const yOf = (floorId: string) => {
    const i = floors.findIndex((f) => f.id === floorId);
    const f = floors[i];
    return f ? (f.elevationMm + i * opts.explodeMm) * M : 0;
  };
  const ceilingOf = (floorId: string) => floors.find((f) => f.id === floorId)?.ceilingHeightMm ?? 2440;

  // Room floors.
  for (const r of plan.rooms) {
    if (!r.polygon || r.polygon.length < 3 || opts.hidden.has(r.floorId)) continue;
    const shape = new THREE.Shape(r.polygon.map(([x, y]) => new THREE.Vector2(x * M, y * M)));
    const geo = track(new THREE.ShapeGeometry(shape));
    const mat = track(
      new THREE.MeshBasicMaterial({
        color: pal.accent,
        transparent: true,
        opacity: 0.08,
        side: THREE.DoubleSide,
      }),
    );
    const mesh = new THREE.Mesh(geo, mat);
    mesh.rotation.x = Math.PI / 2; // shape is in x/y; lay it flat with plan y → +z
    mesh.position.y = yOf(r.floorId) + 0.005;
    group.add(mesh);
    const edges = track(new THREE.EdgesGeometry(geo));
    const line = new THREE.LineSegments(edges, track(new THREE.LineBasicMaterial({ color: pal.roomLine })));
    line.rotation.x = Math.PI / 2;
    line.position.y = yOf(r.floorId) + 0.006;
    group.add(line);
  }

  // Walls.
  const box = track(new THREE.BoxGeometry(1, 1, 1));
  const wallMats = new Map<string, THREE.Material>();
  for (const w of plan.walls) {
    if (opts.hidden.has(w.floorId)) continue;
    const len = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]) * M;
    if (len <= 0) continue;
    const h = (w.heightMm ?? ceilingOf(w.floorId)) * M;
    let mat = wallMats.get(w.material);
    if (!mat) {
      mat = track(
        new THREE.MeshLambertMaterial({
          color: WALL_COLORS[w.material as WallMaterial] ?? '#c9d1d9',
          transparent: true,
          opacity: w.material === 'glass' ? 0.35 : 0.75,
        }),
      );
      wallMats.set(w.material, mat);
    }
    const mesh = new THREE.Mesh(box, mat);
    mesh.scale.set(len, h, Math.max(w.thicknessMm * M, 0.05));
    mesh.position.set(((w.a[0] + w.b[0]) / 2) * M, yOf(w.floorId) + h / 2, ((w.a[1] + w.b[1]) / 2) * M);
    mesh.rotation.y = -Math.atan2(w.b[1] - w.a[1], w.b[0] - w.a[0]);
    group.add(mesh);
  }

  // Devices.
  const dot = track(new THREE.SphereGeometry(0.12, 16, 12));
  const devMats = new Map<string, THREE.Material>();
  for (const d of plan.devices) {
    if (!d.at || !d.floorId || opts.hidden.has(d.floorId)) continue;
    const color = pal.device[deviceLayer(d)];
    let mat = devMats.get(color);
    if (!mat) {
      mat = track(new THREE.MeshLambertMaterial({ color, emissive: color, emissiveIntensity: 0.35 }));
      devMats.set(color, mat);
    }
    const y = yOf(d.floorId) + deviceHeightMm(d, ceilingOf(d.floorId)) * M;
    const mesh = new THREE.Mesh(dot, mat);
    mesh.position.set(d.at[0] * M, y, d.at[1] * M);
    mesh.userData = { name: d.name };
    group.add(mesh);
    if (opts.labels) {
      const sprite = labelSprite(d.name, pal.text, track);
      sprite.position.set(d.at[0] * M, y + 0.35, d.at[1] * M);
      group.add(sprite);
    }
  }

  // Risers: a shaft from the bottom floor to the top floor's ceiling.
  for (const r of plan.risers) {
    const top = floors.find((f) => f.id === r.topFloorId);
    const y0 = yOf(r.bottomFloorId);
    const y1 = top ? yOf(top.id) + top.ceilingHeightMm * M : y0 + 3;
    const radius = Math.max((r.innerDiameterMm ?? 50) * M, 0.05);
    const geo = track(new THREE.CylinderGeometry(radius, radius, Math.max(y1 - y0, 0.1), 16, 1, true));
    const mat = track(
      new THREE.MeshBasicMaterial({
        color: pal.conduit,
        transparent: true,
        opacity: 0.6,
        side: THREE.DoubleSide,
      }),
    );
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(r.x * M, (y0 + y1) / 2, r.y * M);
    group.add(mesh);
    if (opts.labels) {
      const sprite = labelSprite(`${r.name} (${r.cableCount} cables)`, pal.muted, track);
      sprite.position.set(r.x * M, y1 + 0.3, r.y * M);
      group.add(sprite);
    }
  }
  return { group, dispose: () => disposables.forEach((x) => x.dispose()) };
}

/** A text label drawn on a canvas texture (no font files to fetch). */
function labelSprite(text: string, color: string, track: <T extends { dispose: () => void }>(x: T) => T) {
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d')!;
  const font = '600 28px Inter, system-ui, sans-serif';
  ctx.font = font;
  c.width = Math.ceil(ctx.measureText(text).width) + 16;
  c.height = 40;
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 8, 20);
  const tex = track(new THREE.CanvasTexture(c));
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(
    track(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true })),
  );
  sprite.scale.set((c.width / c.height) * 0.3, 0.3, 1);
  return sprite;
}

function webglAvailable(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') ?? c.getContext('webgl'));
  } catch {
    return false;
  }
}

export default function ThreeTab({ plan }: { plan: FloorPlan }) {
  const { display } = useApp();
  const theme = display?.theme === 'light' ? 'light' : 'dark';
  const wrap = useRef<HTMLDivElement>(null);
  const ctx = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    render: () => void;
  } | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [explode, setExplode] = useState(0);
  const [labels, setLabels] = useState(true);
  const supported = useMemo(webglAvailable, []);
  const floors = useMemo(() => [...plan.floors].sort((a, b) => a.level - b.level), [plan.floors]);

  // Renderer, camera and controls: once.
  useEffect(() => {
    const el = wrap.current;
    if (!el || !supported) return;
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.add(new THREE.AmbientLight(0xffffff, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.2);
    sun.position.set(10, 20, 8);
    scene.add(sun);
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 500);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = false;
    const render = () => renderer.render(scene, camera);
    controls.addEventListener('change', render);
    const resize = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      renderer.setSize(w, h);
      camera.aspect = w / Math.max(h, 1);
      camera.updateProjectionMatrix();
      render();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    ctx.current = { renderer, scene, camera, controls, render };
    resize();
    return () => {
      ro.disconnect();
      controls.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      ctx.current = null;
    };
  }, [supported]);

  // Scene contents: whenever the plan or the options change.
  const first = useRef(true);
  useEffect(() => {
    const c = ctx.current;
    if (!c) return;
    c.scene.background = new THREE.Color(PALETTES[theme].bg);
    const built = buildScene(plan, { hidden, explodeMm: explode, labels, theme });
    c.scene.add(built.group);
    if (first.current) {
      // Frame everything once; later changes keep the user's camera.
      first.current = false;
      const b = new THREE.Box3().setFromObject(built.group);
      const center = b.getCenter(new THREE.Vector3());
      const size = b.getSize(new THREE.Vector3()).length() || 10;
      c.controls.target.copy(center);
      c.camera.position.set(center.x + size * 0.6, center.y + size * 0.7, center.z + size * 0.9);
      c.controls.update();
    }
    c.render();
    return () => {
      c.scene.remove(built.group);
      built.dispose();
    };
  }, [plan, hidden, explode, labels, theme]);

  if (!supported)
    return (
      <p className="rounded-md border border-border p-4 text-sm text-muted">
        This browser can't show 3D (WebGL is off or unavailable). The Plan tab has everything the 3D view
        shows.
      </p>
    );
  return (
    <div className="flex h-[70vh] min-h-96 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-4 text-sm">
        {floors.map((f) => (
          <label key={f.id} className="flex items-center gap-1.5">
            <Checkbox
              checked={!hidden.has(f.id)}
              onChange={(e) =>
                setHidden((cur) => {
                  const next = new Set(cur);
                  if (e.target.checked) next.delete(f.id);
                  else next.add(f.id);
                  return next;
                })
              }
            />
            {f.name}
          </label>
        ))}
        <label className="flex items-center gap-2">
          Spread floors
          <input
            type="range"
            min={0}
            max={6000}
            step={250}
            value={explode}
            aria-label="Spread floors apart"
            onChange={(e) => setExplode(Number(e.target.value))}
          />
        </label>
        <label className="flex items-center gap-1.5">
          <Checkbox checked={labels} onChange={(e) => setLabels(e.target.checked)} />
          Labels
        </label>
        <span className="text-xs text-muted">Drag to orbit, right-drag to pan, scroll to zoom.</span>
      </div>
      <div
        ref={wrap}
        className="min-h-0 flex-1 overflow-hidden rounded-md border border-border"
        data-testid="three-view"
      />
    </div>
  );
}
