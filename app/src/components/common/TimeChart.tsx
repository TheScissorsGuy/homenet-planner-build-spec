/**
 * A time-series line chart on Apache ECharts (§2). Only the pieces used here are imported, so the
 * bundle stays small, and it renders to SVG so it's crisp and prints. Colours come from the app's
 * theme variables, read when the chart draws, so light/dark both work.
 */
import { useEffect, useRef } from 'react';
import * as echarts from 'echarts/core';
import { LineChart, BarChart } from 'echarts/charts';
import {
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TooltipComponent,
} from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { cn } from '@/lib/utils';

echarts.use([
  LineChart,
  BarChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  MarkLineComponent,
  DataZoomComponent,
  SVGRenderer,
]);

export interface TimeSeries {
  name: string;
  points: Array<[string, number | null]>;
  /** Draw on the right-hand axis (when the chart has two units). */
  right?: boolean;
  type?: 'line' | 'bar';
  area?: boolean;
  color?: string;
}

/** Categorical colours that read on both themes (validated for contrast against panel colours). */
export const SERIES_COLORS = ['#38bdf8', '#a78bfa', '#f59e0b', '#22c55e', '#f472b6', '#94a3b8'];

function cssVar(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

export function TimeChart({
  series,
  format = (v) => String(Math.round(v * 10) / 10),
  formatRight,
  height = 220,
  min,
  max,
  threshold,
  className,
  testId,
}: {
  series: TimeSeries[];
  format?: (v: number) => string;
  formatRight?: (v: number) => string;
  height?: number;
  min?: number;
  max?: number;
  /** A dashed line at a limit (e.g. the alert threshold). */
  threshold?: number;
  className?: string;
  testId?: string;
}) {
  const el = useRef<HTMLDivElement>(null);
  const chart = useRef<echarts.ECharts | null>(null);

  useEffect(() => {
    if (!el.current) return;
    const c = echarts.init(el.current, undefined, { renderer: 'svg' });
    chart.current = c;
    const ro = new ResizeObserver(() => c.resize());
    ro.observe(el.current);
    return () => {
      ro.disconnect();
      c.dispose();
      chart.current = null;
    };
  }, []);

  useEffect(() => {
    const c = chart.current;
    if (!c) return;
    const fg = cssVar('--hn-fg', '#e5e9f0');
    const muted = cssVar('--hn-muted', '#8b95a7');
    const border = cssVar('--hn-border', '#263044');
    const panel = cssVar('--hn-panel', '#111827');
    const hasRight = series.some((s) => s.right);
    const axis = (fmt: (v: number) => string, extra: object = {}) => ({
      type: 'value' as const,
      axisLabel: { color: muted, fontSize: 10, formatter: fmt },
      splitLine: { lineStyle: { color: border, opacity: 0.6 } },
      ...extra,
    });
    c.setOption(
      {
        animation: false,
        textStyle: { fontFamily: 'Inter Variable, system-ui, sans-serif' },
        grid: {
          left: 8,
          right: hasRight ? 8 : 16,
          top: series.length > 1 ? 28 : 12,
          bottom: 8,
          containLabel: true,
        },
        legend:
          series.length > 1
            ? { top: 0, left: 0, textStyle: { color: muted, fontSize: 11 }, itemWidth: 12, itemHeight: 8 }
            : undefined,
        tooltip: {
          trigger: 'axis',
          backgroundColor: panel,
          borderColor: border,
          textStyle: { color: fg, fontSize: 12 },
          valueFormatter: (v: unknown) => (typeof v === 'number' ? format(v) : '—'),
        },
        xAxis: {
          type: 'time',
          axisLabel: { color: muted, fontSize: 10, hideOverlap: true },
          axisLine: { lineStyle: { color: border } },
          splitLine: { show: false },
        },
        yAxis: hasRight
          ? [axis(format, { min, max }), axis(formatRight ?? format, { splitLine: { show: false } })]
          : axis(format, { min, max }),
        series: series.map((s, i) => {
          const color = s.color ?? SERIES_COLORS[i % SERIES_COLORS.length];
          return {
            name: s.name,
            type: s.type ?? 'line',
            yAxisIndex: s.right && hasRight ? 1 : 0,
            showSymbol: false,
            connectNulls: false,
            smooth: false,
            lineStyle: { width: 1.5, color },
            itemStyle: { color },
            areaStyle: s.area ? { color, opacity: 0.12 } : undefined,
            data: s.points.map(([t, v]) => [t, v]),
            markLine:
              threshold != null && i === 0
                ? {
                    silent: true,
                    symbol: 'none',
                    label: { show: false },
                    lineStyle: { color: '#ef4444', type: 'dashed', width: 1 },
                    data: [{ yAxis: threshold }],
                  }
                : undefined,
          };
        }),
      },
      { notMerge: true },
    );
  }, [series, format, formatRight, min, max, threshold]);

  const empty = series.every((s) => s.points.length === 0);
  return (
    <div className={cn('relative', className)} style={{ height }} data-testid={testId}>
      <div ref={el} className="absolute inset-0" />
      {empty ? (
        <div className="absolute inset-0 flex items-center justify-center text-xs text-muted">
          No data in this range yet.
        </div>
      ) : null}
    </div>
  );
}
