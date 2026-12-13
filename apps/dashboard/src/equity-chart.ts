import { TIMEFRAME_MILLISECONDS, type Timeframe } from "@dodash/domain";
import type { PaperValuationView, PnlEquityPointView } from "./dashboard-api.js";

type ChartPoint = Pick<PnlEquityPointView, "t" | "equity"> & {
  readonly valuation: Pick<PaperValuationView, "candleClosedAt" | "timeframe">;
};

// The SQL window can omit every product for an entire span. A line requires
// evidence of consecutive closes, regardless of RPC or collection latency.
const consecutiveCloses = (left: ChartPoint, right: ChartPoint): boolean => {
  const { timeframe, candleClosedAt } = left.valuation;
  return timeframe !== null && Object.hasOwn(TIMEFRAME_MILLISECONDS, timeframe) &&
    timeframe === right.valuation.timeframe &&
    candleClosedAt !== null && right.valuation.candleClosedAt !== null &&
    right.valuation.candleClosedAt - candleClosedAt === TIMEFRAME_MILLISECONDS[timeframe as Timeframe];
};

// Execution times differ between products. Only a dated close can join them.
export const consolidatedEquity = (
  points: readonly PnlEquityPointView[],
  products: readonly string[],
): ChartPoint[] => {
  const closes = new Map<number, Map<string | null, PnlEquityPointView>>();
  const series: ChartPoint[] = [];
  for (const point of points) {
    const close = point.valuation.candleClosedAt;
    if (close === null) {
      // Mark a break at the observation time, never substitute it for a close.
      series.push({ t: point.t, equity: null, valuation: point.valuation });
      continue;
    }
    // A one-minute poll can see the same five-minute close several times.
    // Select before checking quality so a later gap cannot revive an old value.
    const group = closes.get(close) ?? new Map<string | null, PnlEquityPointView>();
    const id = point.productId ?? null;
    const previous = group.get(id);
    if (!previous || point.t >= previous.t) group.set(id, point);
    closes.set(close, group);
  }

  const orderedProducts = [...products].sort();
  for (const [t, group] of closes) {
    const { valuation } = group.values().next().value!;
    const timeframe = valuation.timeframe;
    const values = new Map<string, number>();
    for (const point of group.values()) {
      if (point.productId && point.equity !== null && point.valuation.timeframe === timeframe) {
        values.set(point.productId, point.equity);
      }
    }
    const complete = group.size === products.length && products.every((id) => values.has(id));
    const total = complete ? orderedProducts.reduce((sum, id) => sum + values.get(id)!, 0) : null;
    series.push({ t, equity: Number.isFinite(total) ? total : null, valuation });
  }
  return series.sort((left, right) => left.t - right.t);
};

export const equityGeometry = (points: readonly ChartPoint[]) => {
  const values = points.flatMap(({ equity }) => equity === null ? [] : [equity]);
  if (values.length === 0) {
    return { count: 0, min: null, max: null, last: null, line: "", area: "", markers: [] };
  }
  const min = Math.min(...values);
  const max = Math.max(...values);
  const times = points.map((point) => point.t);
  const start = Math.min(...times);
  const duration = Math.max(...times) - start;
  const coordinates = points.map(({ t, equity }, index) => equity === null ? null : {
    index,
    x: duration > 0 ? 8 + ((t - start) / duration) * 584 : 300,
    y: max > min ? 146 - ((equity - min) / (max - min)) * 132 : 80,
  });
  const lines: string[] = [];
  const areas: string[] = [];
  const markers = [];
  let segment = "";
  let firstX = "";
  for (const point of coordinates) {
    if (point === null) continue;
    const x = point.x.toFixed(1);
    const y = point.y.toFixed(1);
    if (!segment) firstX = x;
    segment += `${segment ? " L" : "M"}${x},${y}`;
    const next = points[point.index + 1];
    if (next && next.equity !== null && consecutiveCloses(points[point.index]!, next)) continue;
    lines.push(segment);
    areas.push(`${segment} L${x},160 L${firstX},160 Z`);
    markers.push(point);
    segment = "";
  }
  return {
    count: values.length,
    min,
    max,
    last: points.at(-1)?.equity ?? null,
    line: lines.join(" "),
    area: areas.join(" "),
    markers,
  };
};
