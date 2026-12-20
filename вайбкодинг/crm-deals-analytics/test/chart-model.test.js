import test from "node:test";
import assert from "node:assert/strict";

import {
  barConclusion,
  barSeries,
  chartGroupColor,
  lineConclusion,
  lineSeries,
  normalizeChartType,
  normalizeFunnelView,
  pieConclusion,
  pieSeries,
} from "../public/chart-model.js";

const groups = [
  {
    categoryId: 0,
    categoryName: "Квалификационная воронка",
    count: 10,
    share: 50,
    stages: [{ color: "#123456" }],
  },
  {
    categoryId: 7,
    categoryName: "ITF Enterprise",
    count: 6,
    share: 30,
    stages: [{ color: "#ff0000" }],
  },
  {
    categoryId: 8,
    categoryName: "Продажа услуг",
    count: 4,
    share: 20,
    stages: [],
  },
];

const timeline = [
  { date: "2026-12-01", count: 1 },
  { date: "2026-12-02", count: 2 },
  { date: "2026-12-03", count: 1 },
  { date: "2026-12-04", count: 3 },
  { date: "2026-12-05", count: 5 },
  { date: "2026-12-06", count: 4 },
  { date: "2026-12-07", count: 4 },
];

test("view and chart type values are normalized", () => {
  assert.equal(normalizeFunnelView("charts"), "charts");
  assert.equal(normalizeFunnelView("nope"), "list");
  assert.equal(normalizeChartType("line"), "line");
  assert.equal(normalizeChartType("pie"), "pie");
  assert.equal(normalizeChartType("nope"), "bar");
});

test("bar and pie series use funnel counts and portal colors", () => {
  const rows = barSeries(groups);
  assert.deepEqual(
    rows.map((row) => row.label),
    ["Квалификационная воронка", "ITF Enterprise", "Продажа услуг"],
  );
  assert.deepEqual(
    rows.map((row) => row.value),
    [10, 6, 4],
  );
  assert.equal(rows[0].color, "#123456");
  assert.match(rows[2].color, /^#[0-9a-f]{6}$/i);

  const pie = pieSeries(groups);
  assert.equal(pie.total, 20);
  assert.deepEqual(
    pie.slices.map((slice) => slice.share),
    [50, 30, 20],
  );
});

test("line series keeps dated points and chart conclusions are data-driven", () => {
  assert.deepEqual(
    lineSeries(timeline).map((point) => point.value),
    [1, 2, 1, 3, 5, 4, 4],
  );
  assert.equal(
    barConclusion(groups),
    "Лидер — «Квалификационная воронка»: 10 сделок. Замыкает «Продажа услуг»: 4 сделки.",
  );
  assert.equal(
    lineConclusion(timeline),
    "Пик — 05.12: 5 сделок. В среднем 2,9 сделки в день; во второй половине периода активность выше.",
  );
  assert.equal(
    pieConclusion(groups),
    "Крупнейшая доля — «Квалификационная воронка»: 50% (10 сделок). Наименьшая — «Продажа услуг»: 20%.",
  );
});

test("empty data produces a clear conclusion", () => {
  const emptyGroups = groups.map((group) => ({ ...group, count: 0 }));
  const emptyTimeline = timeline.map((point) => ({ ...point, count: 0 }));

  assert.equal(barConclusion(emptyGroups), "За выбранный период сделок нет.");
  assert.equal(lineConclusion(emptyTimeline), "За выбранный период сделок нет.");
  assert.equal(pieConclusion(emptyGroups), "За выбранный период сделок нет.");
  assert.match(chartGroupColor({ stages: [] }, 1), /^#[0-9a-f]{6}$/i);
});
