import { useEffect, useRef } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { axisSize, formatDuration } from "./layout";

export type Series = { label: string; values: Array<number | null>; color?: string };

const palette = ["#5dd6c0", "#ff756d", "#e9bc68", "#7ea8ff", "#c58bff", "#68d391"];

// One small themed time-series chart. Deliberately not a dashboard builder:
// callers hand in aligned hourly samples and get axes, hover and a legend.
export function Chart({ hours, series, height = 180, unit = "", compact = false, markers = [] }: { hours: string[]; series: Series[]; height?: number; unit?: string; compact?: boolean; markers?: number[] }) {
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<uPlot | undefined>(undefined);

  useEffect(() => {
    if (!host.current) return;
    const xs = hours.map((value) => Math.floor(new Date(value).valueOf() / 1000));
    const data = [xs, ...series.map((item) => item.values)] as uPlot.AlignedData;
    const options: uPlot.Options = {
      width: host.current.clientWidth || 320,
      height,
      padding: [8, 18, 0, 0],
      legend: { show: !compact, live: true },
      cursor: { focus: { prox: 24 }, drag: { x: false, y: false } },
      scales: { x: { time: true } },
      axes: [
        { show: !compact, stroke: "#68727b", font: "10px 'JetBrains Mono', monospace", grid: { stroke: "rgba(255,255,255,.06)", width: 1 }, ticks: { stroke: "rgba(255,255,255,.14)", width: 1 } },
        { stroke: "#68727b", font: "10px 'JetBrains Mono', monospace", size: (_self, values) => axisSize(values ?? []), grid: { stroke: "rgba(255,255,255,.06)", width: 1 }, ticks: { stroke: "rgba(255,255,255,.14)", width: 1 }, values: (_self, splits) => splits.map((value) => formatTick(value, unit)) },
      ],
      hooks: { draw: [(self) => { if (!markers.length) return; const { ctx } = self; const { left, top, width, height: box } = self.bbox; ctx.save(); ctx.strokeStyle = "#ff756d"; ctx.lineWidth = 1; ctx.setLineDash([3, 3]); let lastPx = -Infinity; for (const index of markers) { const x = xs[index]; if (x === undefined) continue; const px = Math.round(self.valToPos(x, "x", true)); if (px < left || px > left + width || px - lastPx < 8) continue; lastPx = px; ctx.beginPath(); ctx.moveTo(px, top); ctx.lineTo(px, top + box); ctx.stroke(); } ctx.restore(); }] },
      series: [
        {},
        ...series.map((item, index): uPlot.Series => ({
          label: item.label,
          stroke: item.color ?? palette[index % palette.length] ?? "#5dd6c0",
          width: 1.6,
          points: { show: false },
          value: (_self, value) => (value === null || value === undefined ? "—" : unit === "ms" ? `${formatDuration(value)} (${value} ms)` : formatTick(value, unit)),
        })),
      ],
    };
    chart.current = new uPlot(options, data, host.current);
    const resize = new ResizeObserver(() => { if (host.current && chart.current) chart.current.setSize({ width: host.current.clientWidth, height }); });
    resize.observe(host.current);
    return () => { resize.disconnect(); chart.current?.destroy(); chart.current = undefined; };
  }, [hours, series, height, unit, compact, markers]);

  return <div className="chart" ref={host} />;
}

function formatTick(value: number, unit: string): string {
  if (unit === "ms") return formatDuration(value);
  if (unit === "%") return `${Number(value.toFixed(1))}%`;
  if (unit === "MB") return `${Math.round(value)} MB`;
  if (Math.abs(value) >= 1000) return new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(value);
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(value);
}
