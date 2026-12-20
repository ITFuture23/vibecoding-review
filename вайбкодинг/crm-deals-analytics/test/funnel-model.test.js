import assert from "node:assert/strict";
import test from "node:test";

import {
  aggregateSums,
  buildFunnelGroups,
  defaultCollapsed,
  portalStageColor,
} from "../public/funnel-model.js";

const stages = [
  {
    categoryId: 0,
    categoryName: "Основная",
    stageId: "NEW",
    name: "Новая",
    color: "#39a8ef",
    count: 2,
    sums: [{ currency: "RUB", amount: 100 }],
  },
  {
    categoryId: 0,
    categoryName: "Основная",
    stageId: "WON",
    name: "Успех",
    color: "not-a-color",
    count: 1,
    sums: [{ currency: "RUB", amount: 50 }],
  },
  {
    categoryId: 7,
    categoryName: "Тендеры",
    stageId: "C7:NEW",
    name: "Новый тендер",
    color: "#ff5752",
    count: 3,
    sums: [{ currency: "RUB", amount: 300 }],
  },
];

test("groups are built per funnel with deals, sums and share", () => {
  const groups = buildFunnelGroups(stages);

  assert.equal(groups.length, 2);
  assert.equal(groups[0].categoryName, "Основная");
  assert.equal(groups[0].count, 3);
  assert.deepEqual(groups[0].sums, [{ currency: "RUB", amount: 150 }]);
  assert.equal(groups[0].share, 50);
  assert.equal(groups[1].count, 3);
  assert.equal(groups[1].share, 50);
});

test("sums in different currencies are never added together", () => {
  const sums = aggregateSums([
    { sums: [{ currency: "RUB", amount: 100 }, { currency: "USD", amount: 20 }] },
    { sums: [{ currency: "RUB", amount: 50 }] },
  ]);

  assert.deepEqual(sums, [
    { currency: "RUB", amount: 150 },
    { currency: "USD", amount: 20 },
  ]);
});

test("all funnels start collapsed, a single funnel stays expanded", () => {
  assert.equal(defaultCollapsed("all", 3), true);
  assert.equal(defaultCollapsed("all", 1), false);
  assert.equal(defaultCollapsed("7", 3), false);
  assert.equal(defaultCollapsed(0, 2), false);
});

test("stage color comes from the portal and falls back when it is invalid", () => {
  assert.equal(portalStageColor({ color: "#39a8ef" }, "#000000"), "#39a8ef");
  assert.equal(portalStageColor({ color: "not-a-color" }, "#000000"), "#000000");
  assert.equal(portalStageColor({}, "#000000"), "#000000");
});
