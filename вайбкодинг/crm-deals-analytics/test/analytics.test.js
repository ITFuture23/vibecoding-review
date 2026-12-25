import test from "node:test";
import assert from "node:assert/strict";

import {
  aggregateDeals,
  buildStageCatalog,
  stageKey,
} from "../src/analytics.js";

const categories = [
  { id: 0, name: "Основная воронка", sort: 100, isDefault: true },
  { id: 7, name: "ITF Enterprise", sort: 900, isDefault: false },
];

const statusesByCategory = {
  0: [
    { statusId: "NEW", name: "Новая", sort: 10, semantics: null, color: "#39a8ef" },
    { statusId: "EMPTY", name: "Пустая стадия", sort: 20, semantics: null, color: "#999999" },
    { statusId: "WON", name: "Успех", sort: 60, semantics: "S", color: "#7bd500" },
    { statusId: "LOSE", name: "Провал", sort: 70, semantics: "F", color: "#ff5752" },
  ],
  7: [
    { statusId: "C7:NEW", name: "Подготовка", sort: 10, semantics: null, color: "#1F86FF" },
    { statusId: "C7:WON", name: "Оплата получена", sort: 90, semantics: "S", color: "#7BD500" },
    { statusId: "C7:LOSE", name: "Отказ", sort: 100, semantics: "F", color: "#FF5752" },
  ],
};

const stages = buildStageCatalog(categories, statusesByCategory);

const period = {
  preset: "custom",
  fromDate: "2026-12-01",
  toDate: "2026-12-07",
  fromIso: "2026-12-01T00:00:00+03:00",
  toIso: "2026-12-08T00:00:00+03:00",
  label: "Произвольный период",
  rangeLabel: "01.12.2026 — 07.12.2026",
  timeZone: "Europe/Moscow",
};

function deal(overrides) {
  return {
    id: 1,
    title: "Сделка",
    amount: 0,
    currency: "RUB",
    stageId: "NEW",
    categoryId: 0,
    assignedById: 1,
    createdAt: "2026-12-05T10:00:00.000Z",
    ...overrides,
  };
}

// Mirrors the shape POST /deals/aggregate returns: one row per
// (categoryId, stageId, stageSemanticId, currency) with count and amount sum.
function aggregateGroups(deals, catalog = stages) {
  const buckets = new Map();
  for (const row of deals) {
    const categoryId = Number(row.categoryId) || 0;
    const stage = catalog.find((item) => item.categoryId === categoryId && item.stageId === row.stageId);
    const semantics = stage?.semantics || null;
    const currency = row.currency || "";
    const key = JSON.stringify([categoryId, row.stageId, semantics, currency]);
    if (!buckets.has(key)) {
      buckets.set(key, {
        categoryId,
        stageId: row.stageId,
        stageSemanticId: semantics,
        currency,
        count: 0,
        sum: 0,
      });
    }
    const bucket = buckets.get(key);
    bucket.count += 1;
    bucket.sum += Number(row.amount) || 0;
  }
  return [...buckets.values()].map((bucket) => ({
    categoryId: bucket.categoryId,
    stageId: bucket.stageId,
    stageSemanticId: bucket.stageSemanticId,
    currency: bucket.currency,
    count: bucket.count,
    aggregates: { amount: { sum: bucket.sum } },
  }));
}

function report(deals, { catalog = stages, recentDeals = [], usersById = new Map() } = {}) {
  return aggregateDeals({
    groups: aggregateGroups(deals, catalog),
    stages: catalog,
    categories,
    period,
    recentDeals,
    usersById,
  });
}

test("stage catalog keeps every stage, including stages without deals", () => {
  assert.equal(stages.length, 7);
  assert.deepEqual(
    stages.map((stage) => stage.stageId),
    ["NEW", "EMPTY", "WON", "LOSE", "C7:NEW", "C7:WON", "C7:LOSE"],
  );
  assert.equal(stages[4].categoryName, "ITF Enterprise");
  assert.equal(stages[0].name, "Новая");
});

test("stage catalog derives semantics from the extra field when needed", () => {
  const derived = buildStageCatalog(categories, {
    0: [{ statusId: "WON", name: "Успех", sort: 1, semantics: null, extra: { SEMANTICS: "success" } }],
  });

  assert.equal(derived.find((stage) => stage.stageId === "WON")?.semantics, "S");
});

test("same stage ids in different funnels stay separate", () => {
  const catalog = buildStageCatalog(categories, {
    0: [{ statusId: "NEW", name: "Новая", sort: 10, semantics: null }],
    7: [{ statusId: "NEW", name: "Подготовка", sort: 10, semantics: null }],
  });
  const result = report(
    [
      deal({ id: 1, stageId: "NEW", categoryId: 0, amount: 100 }),
      deal({ id: 2, stageId: "NEW", categoryId: 7, amount: 500 }),
    ],
    { catalog },
  );

  const stageNew = result.stages.find((stage) => stage.key === stageKey(0, "NEW"));
  const stageC7New = result.stages.find((stage) => stage.key === stageKey(7, "NEW"));
  assert.equal(stageNew.count, 1);
  assert.equal(stageNew.sums[0].amount, 100);
  assert.equal(stageC7New.count, 1);
  assert.equal(stageC7New.sums[0].amount, 500);
});

test("C7: prefixed deal stage maps to its own dictionary row", () => {
  const result = report([
    deal({ id: 1, categoryId: 7, stageId: "C7:NEW", amount: 500 }),
    deal({ id: 2, categoryId: 7, stageId: "C7:WON", amount: 700 }),
  ]);

  const stage = result.stages.find((item) => item.key === stageKey(7, "C7:NEW"));
  assert.equal(stage.name, "Подготовка");
  assert.equal(stage.count, 1);
  assert.equal(result.warnings.unknownStages.length, 0);
});

test("open KPI excludes won and lost stages and keeps currencies apart", () => {
  const result = report([
    deal({ id: 1, stageId: "NEW", amount: 100, currency: "RUB" }),
    deal({ id: 2, stageId: "WON", amount: 300, currency: "RUB" }),
    deal({ id: 3, categoryId: 7, stageId: "C7:NEW", amount: 500, currency: "USD" }),
    deal({ id: 4, categoryId: 7, stageId: "C7:WON", amount: 700, currency: "USD" }),
    deal({ id: 5, stageId: "LOSE", amount: 50, currency: "RUB" }),
    deal({ id: 6, stageId: "CUSTOM", amount: 10, currency: "EUR" }),
  ]);

  assert.equal(result.kpi.open.count, 3);
  assert.deepEqual(result.kpi.open.byCurrency, [
    { currency: "EUR", amount: 10 },
    { currency: "RUB", amount: 100 },
    { currency: "USD", amount: 500 },
  ]);
  assert.equal(result.kpi.won.count, 2);
  assert.equal(result.kpi.total.count, 6);
});

test("average check is computed per currency and is null without won deals", () => {
  const withWon = report([
    deal({ id: 1, stageId: "WON", amount: 300, currency: "RUB" }),
    deal({ id: 2, stageId: "WON", amount: 100, currency: "RUB" }),
    deal({ id: 3, categoryId: 7, stageId: "C7:WON", amount: 900, currency: "USD" }),
  ]);

  assert.deepEqual(withWon.kpi.avgCheck.byCurrency, [
    { currency: "RUB", amount: 200, count: 2 },
    { currency: "USD", amount: 900, count: 1 },
  ]);
  assert.equal(withWon.kpi.avgCheck.available, true);

  const withoutWon = report([deal({ id: 1, stageId: "NEW", amount: 300 })]);

  assert.deepEqual(withoutWon.kpi.avgCheck.byCurrency, []);
  assert.equal(withoutWon.kpi.avgCheck.available, false);
});

test("stage shares are calculated from the whole filtered selection", () => {
  const result = report([
    deal({ id: 1, stageId: "NEW", amount: 100 }),
    deal({ id: 2, stageId: "NEW", amount: 100 }),
    deal({ id: 3, stageId: "WON", amount: 100 }),
    deal({ id: 4, stageId: "LOSE", amount: 100 }),
  ]);

  const stageNew = result.stages.find((stage) => stage.stageId === "NEW");
  assert.equal(stageNew.count, 2);
  assert.equal(stageNew.share, 50);
  assert.equal(result.stages.find((stage) => stage.stageId === "EMPTY").share, 0);
});

test("stage series feeds the line chart in stage order", () => {
  const result = report([
    deal({ id: 1, stageId: "NEW" }),
    deal({ id: 2, stageId: "NEW" }),
    deal({ id: 3, stageId: "WON" }),
  ]);

  assert.deepEqual(
    result.stageSeries.map((point) => point.label),
    ["Новая", "Пустая стадия", "Успех", "Провал", "Подготовка", "Оплата получена", "Отказ"],
  );
  assert.deepEqual(
    result.stageSeries.map((point) => point.count),
    [2, 0, 1, 0, 0, 0, 0],
  );
});

test("recent deals are sorted by creation date and keep unknown users safe", () => {
  const result = report([deal({ id: 1 })], {
    recentDeals: [
      deal({ id: 1, createdAt: "2026-12-03T10:00:00.000Z", assignedById: 1 }),
      deal({ id: 2, createdAt: "2026-12-07T10:00:00.000Z", assignedById: 99 }),
      deal({ id: 3, createdAt: "2026-12-05T10:00:00.000Z", assignedById: 2 }),
    ],
    usersById: new Map([
      [1, { name: "Тест", lastName: "№2" }],
      [2, { name: "Тест", lastName: "№10" }],
    ]),
  });

  assert.deepEqual(
    result.recentDeals.map((item) => item.id),
    [2, 3, 1],
  );
  assert.equal(result.recentDeals[0].assignedName, "Пользователь не найден");
  assert.equal(result.recentDeals[1].assignedName, "Тест №10");
});

test("unknown stages are counted and reported without failing the dashboard", () => {
  const result = report([deal({ id: 1, stageId: "SOMETHING_NEW", amount: 42 })]);

  const unknown = result.stages.find((stage) => stage.synthetic);
  assert.equal(unknown.count, 1);
  assert.equal(unknown.name, "Стадия SOMETHING_NEW");
  assert.equal(result.warnings.unknownStages.length, 1);
});

test("a deal without a currency is grouped under a neutral label", () => {
  const result = report([deal({ id: 1, amount: 15, currency: "" })]);

  assert.equal(result.kpi.open.byCurrency[0].currency, "—");
  assert.equal(result.kpi.open.byCurrency[0].amount, 15);
});
