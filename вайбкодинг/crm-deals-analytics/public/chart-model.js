import { portalStageColor } from "./funnel-model.js";

const FUNNEL_VIEWS = new Set(["list", "charts"]);
const CHART_TYPES = new Set(["bar", "line", "pie"]);
const CHART_PALETTE = ["#d4af37", "#2f7fd6", "#2a9d8f", "#b8962e", "#7b8190", "#e07a5f", "#6a4c93", "#111317"];

export function normalizeFunnelView(value) {
  return FUNNEL_VIEWS.has(value) ? value : "list";
}

export function normalizeChartType(value) {
  return CHART_TYPES.has(value) ? value : "bar";
}

export function chartGroupColor(group, index = 0) {
  const fallback = CHART_PALETTE[index % CHART_PALETTE.length];
  return portalStageColor(group?.stages?.[0], fallback);
}

export function barSeries(groups) {
  return (Array.isArray(groups) ? groups : []).map((group, index) => ({
    id: String(group?.categoryId ?? index),
    label: String(group?.categoryName || `Воронка ${group?.categoryId ?? index}`),
    value: Number(group?.count) || 0,
    color: chartGroupColor(group, index),
  }));
}

export function pieSeries(groups) {
  const slices = barSeries(groups);
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);
  return {
    total,
    slices: slices.map((slice) => ({
      ...slice,
      share: total > 0 ? (slice.value / total) * 100 : 0,
    })),
  };
}

export function lineSeries(timeline) {
  return (Array.isArray(timeline) ? timeline : [])
    .map((point) => ({
      date: String(point?.date || ""),
      value: Number(point?.count) || 0,
    }))
    .filter((point) => /^\d{4}-\d{2}-\d{2}$/.test(point.date));
}

function dealWord(value) {
  const number = Math.abs(Number(value));
  if (!Number.isInteger(number)) return "сделки";
  const mod100 = number % 100;
  const mod10 = number % 10;
  if (mod100 > 10 && mod100 < 20) return "сделок";
  if (mod10 > 1 && mod10 < 5) return "сделки";
  if (mod10 === 1) return "сделка";
  return "сделок";
}

function deals(value) {
  const number = Number(value) || 0;
  return `${number} ${dealWord(number)}`;
}

function formatPercent(value) {
  const number = Number(value) || 0;
  return `${String(Math.round(number * 10) / 10).replace(".", ",")}%`;
}

function shortDate(date) {
  return `${date.slice(8, 10)}.${date.slice(5, 7)}`;
}

export function barConclusion(groups) {
  const rows = barSeries(groups).filter((row) => row.value > 0);
  if (rows.length === 0) return "За выбранный период сделок нет.";
  const sorted = [...rows].sort((left, right) => right.value - left.value || left.label.localeCompare(right.label, "ru"));
  const top = sorted[0];
  if (sorted.length === 1) return `Все ${deals(top.value)} — в воронке «${top.label}».`;
  const last = sorted[sorted.length - 1];
  return `Лидер — «${top.label}»: ${deals(top.value)}. Замыкает «${last.label}»: ${deals(last.value)}.`;
}

export function lineConclusion(timeline) {
  const points = lineSeries(timeline);
  const total = points.reduce((sum, point) => sum + point.value, 0);
  if (total === 0) return "За выбранный период сделок нет.";

  const peak = points.reduce((best, point) => (point.value > best.value ? point : best), points[0]);
  if (points.length === 1) return `Пик — ${shortDate(peak.date)}: ${deals(peak.value)}.`;

  const average = total / points.length;
  const half = Math.floor(points.length / 2);
  const first = points.slice(0, half).reduce((sum, point) => sum + point.value, 0);
  const second = points.slice(half).reduce((sum, point) => sum + point.value, 0);
  const trend =
    second > first
      ? "во второй половине периода активность выше"
      : second < first
        ? "во второй половине периода активность ниже"
        : "активность в периоде ровная";
  const averageText = average.toFixed(1).replace(".", ",");
  return `Пик — ${shortDate(peak.date)}: ${deals(peak.value)}. В среднем ${averageText} ${dealWord(average)} в день; ${trend}.`;
}

export function pieConclusion(groups) {
  const { total, slices } = pieSeries(groups);
  if (total === 0) return "За выбранный период сделок нет.";

  const sorted = [...slices].sort((left, right) => right.value - left.value || left.label.localeCompare(right.label, "ru"));
  const top = sorted[0];
  if (sorted.length === 1) return `Все ${deals(top.value)} — в воронке «${top.label}» (100%).`;
  const last = sorted[sorted.length - 1];
  return `Крупнейшая доля — «${top.label}»: ${formatPercent(top.share)} (${deals(top.value)}). Наименьшая — «${last.label}»: ${formatPercent(last.share)}.`;
}
