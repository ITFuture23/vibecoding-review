import test from "node:test";
import assert from "node:assert/strict";

import { PortalError } from "../src/portal.js";
import { createAnalyticsService } from "../src/service.js";

const categories = [
  { id: 0, name: "Основная воронка", sort: 100, isDefault: true },
  { id: 7, name: "ITF Enterprise", sort: 900, isDefault: false },
];

const statusesByCategory = {
  0: [
    { statusId: "NEW", name: "Новая", sort: 10, semantics: null, color: "#39a8ef" },
    { statusId: "WON", name: "Успех", sort: 60, semantics: "S", color: "#7bd500" },
    { statusId: "LOSE", name: "Провал", sort: 70, semantics: "F", color: "#ff5752" },
  ],
  7: [
    { statusId: "C7:NEW", name: "Подготовка", sort: 10, semantics: null, color: "#1F86FF" },
    { statusId: "C7:WON", name: "Оплата получена", sort: 90, semantics: "S", color: "#7BD500" },
    { statusId: "C7:LOSE", name: "Отказ", sort: 100, semantics: "F", color: "#FF5752" },
  ],
};

const users = [
  { id: 1, name: "Тест", lastName: "№2", timeZone: "Europe/Moscow" },
  { id: 2, name: "Тест", lastName: "№10", timeZone: "Europe/Moscow" },
];

const deals = [
  {
    id: 1,
    title: "Открытая RUB",
    amount: 100,
    currency: "RUB",
    stageId: "NEW",
    categoryId: 0,
    assignedById: 42,
    createdAt: "2026-12-05T10:00:00.000Z",
  },
  {
    id: 2,
    title: "Выигранная RUB",
    amount: 300,
    currency: "RUB",
    stageId: "WON",
    categoryId: 0,
    assignedById: 42,
    createdAt: "2026-12-04T10:00:00.000Z",
  },
  {
    id: 3,
    title: "Открытая USD",
    amount: 500,
    currency: "USD",
    stageId: "C7:NEW",
    categoryId: 7,
    assignedById: 42,
    createdAt: "2026-12-03T10:00:00.000Z",
  },
  {
    id: 4,
    title: "Выигранная USD",
    amount: 700,
    currency: "USD",
    stageId: "C7:WON",
    categoryId: 7,
    assignedById: 2,
    createdAt: "2026-12-02T10:00:00.000Z",
  },
  {
    id: 5,
    title: "Проваленная",
    amount: 50,
    currency: "RUB",
    stageId: "LOSE",
    categoryId: 0,
    assignedById: 99,
    createdAt: "2026-12-01T10:00:00.000Z",
  },
];

function dealSemantics(deal) {
  const list = statusesByCategory[deal.categoryId] || [];
  const status = list.find((item) => item.statusId === deal.stageId);
  return status?.semantics || null;
}

function filterDeals(filter = {}) {
  let rows = deals;
  if (filter?.assignedById !== undefined) rows = rows.filter((deal) => deal.assignedById === filter.assignedById);
  if (filter?.categoryId !== undefined) rows = rows.filter((deal) => deal.categoryId === filter.categoryId);
  return rows;
}

function groupField(deal, field) {
  if (field === "categoryId") return Number(deal.categoryId) || 0;
  if (field === "stageId") return deal.stageId;
  if (field === "stageSemanticId") return dealSemantics(deal);
  if (field === "currency") return deal.currency || "";
  if (field === "assignedById") return Number(deal.assignedById) || 0;
  return null;
}

function groupRows(rows, groupBy) {
  const fields = Array.isArray(groupBy) ? groupBy : groupBy ? [groupBy] : [];
  const buckets = new Map();
  for (const row of rows) {
    const values = fields.map((field) => groupField(row, field));
    const key = JSON.stringify(values);
    if (!buckets.has(key)) buckets.set(key, { values, count: 0, sum: 0 });
    const bucket = buckets.get(key);
    bucket.count += 1;
    bucket.sum += Number(row.amount) || 0;
  }
  return [...buckets.values()].map((bucket) => {
    const group = { count: bucket.count, aggregates: { amount: { sum: bucket.sum } } };
    fields.forEach((field, index) => {
      group[field] = bucket.values[index];
    });
    return group;
  });
}

function createFakeClient({ timeZone = "Europe/Moscow", visitorId = "42" } = {}) {
  const calls = {
    me: 0,
    usersMe: 0,
    categories: 0,
    stages: [],
    users: 0,
    user: 0,
    aggregate: 0,
    recent: 0,
    lastFilter: null,
  };
  let failure = null;
  let sessionFail = false;

  const client = {
    hasKey: true,
    hasAuthorization: true,
    async fetchMe() {
      calls.me += 1;
      if (sessionFail) throw new PortalError("session_expired", "session expired");
      return { currentUser: { bitrixUserId: visitorId, name: "Тест", timeZone } };
    },
    async fetchUsersMe() {
      calls.usersMe += 1;
      return {
        id: 42,
        name: "Тест",
        lastName: "№2",
        timeZone,
        personalPhoto: "https://b24.example/upload/avatar.jpg",
      };
    },
    async fetchCategories() {
      calls.categories += 1;
      return categories;
    },
    async fetchStages(categoryId) {
      calls.stages.push(Number(categoryId));
      return statusesByCategory[categoryId] || [];
    },
    async fetchUsers() {
      calls.users += 1;
      return users;
    },
    async fetchUser(userId) {
      calls.user += 1;
      return users.find((user) => user.id === Number(userId)) || null;
    },
    async aggregateDeals(filter, { groupBy } = {}) {
      calls.aggregate += 1;
      calls.lastFilter = filter;
      if (failure) throw new PortalError(failure.kind, failure.message, failure.status);
      const rows = filterDeals(filter);
      return { groups: groupRows(rows, groupBy), count: rows.length, truncated: false, meta: {} };
    },
    async fetchRecentDeals(filter, { limit = 20 } = {}) {
      calls.recent += 1;
      if (failure) throw new PortalError(failure.kind, failure.message, failure.status);
      return [...filterDeals(filter)]
        .sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)))
        .slice(0, limit);
    },
  };

  return {
    client,
    calls,
    setFailure(value) {
      failure = value;
    },
    setSessionFail(value) {
      sessionFail = value;
    },
  };
}

let nowValue = new Date("2026-12-07T09:30:00.000Z");

function makeService(fake, overrides = {}) {
  return createAnalyticsService({
    clientFactory: () => fake.client,
    config: {
      keyPresent: true,
      portalDomain: "b24.example",
      analyticsTtlMs: 45_000,
      dictionariesTtlMs: 600_000,
      usersTtlMs: 600_000,
      ...overrides,
    },
    now: () => nowValue,
  });
}

const visitor = { authorization: "Bearer vibe_session_test", userId: "42", name: "Тест" };

test("the first request is 202, then the snapshot is served with live analytics", async () => {
  const fake = createFakeClient();
  const service = makeService(fake);

  const first = service.getAnalytics({ filters: { preset: "today" }, visitor });
  assert.equal(first.status, 202);
  await first.done;

  const second = service.getAnalytics({ filters: { preset: "today" }, visitor });
  assert.equal(second.status, 200);
  assert.equal(second.body.kpi.open.count, 2);
  assert.equal(second.body.kpi.won.count, 2);
  assert.equal(second.body.categories.length, 2);
  assert.equal(second.body.portal.domain, "b24.example");
  assert.equal(second.body.meta.building, false);
  assert.match(second.body.period.fromIso, /\+03:00$/);
  assert.equal(second.body.identity.avatarUrl, "https://b24.example/upload/avatar.jpg");
  assert.equal(fake.calls.me, 1);
  assert.deepEqual(fake.calls.stages, [0, 7]);
});

test("a fresh snapshot is served from cache and force refresh rebuilds it", async () => {
  const fake = createFakeClient();
  const service = makeService(fake);

  await service.getAnalytics({ filters: { preset: "today" }, visitor }).done;
  nowValue = new Date("2026-12-07T09:30:10.000Z");

  const cached = service.getAnalytics({ filters: { preset: "today" }, visitor });
  assert.equal(cached.status, 200);
  assert.equal(fake.calls.aggregate, 2);

  const forced = service.getAnalytics({ filters: { preset: "today" }, visitor, force: true });
  assert.equal(forced.status, 202);
  assert.equal(forced.body.kpi, undefined);
  assert.equal(forced.body.meta.building, true);
  await forced.done;
  assert.equal(fake.calls.aggregate, 4);
  assert.equal(fake.calls.recent, 2);
});

test("dictionaries and users are cached across filter changes", async () => {
  const fake = createFakeClient();
  const service = makeService(fake);

  await service.getAnalytics({ filters: { preset: "today" }, visitor }).done;
  await service.getAnalytics({ filters: { preset: "7d" }, visitor, force: true }).done;

  assert.equal(fake.calls.categories, 1);
  assert.deepEqual(fake.calls.stages, [0, 7]);
  assert.equal(fake.calls.users, 1);
  assert.equal(fake.calls.aggregate, 4);
});

test("the my-deals filter uses the acting visitor id from the session", async () => {
  const fake = createFakeClient();
  const service = makeService(fake);

  const result = service.getAnalytics({
    filters: { preset: "30d", assigned: "me" },
    visitor,
  });
  await result.done;

  assert.equal(fake.calls.lastFilter.assignedById, 42);
  const snapshot = service.getAnalytics({ filters: { preset: "30d", assigned: "me" }, visitor });
  assert.equal(snapshot.body.kpi.open.count, 2);
  assert.equal(snapshot.body.kpi.won.count, 1);
});

test("an employee filter passes assignedById and exposes the employee directory", async () => {
  const fake = createFakeClient();
  const service = makeService(fake);
  const filters = { preset: "7d", assigned: 2 };

  const result = service.getAnalytics({ filters, visitor });
  await result.done;

  assert.equal(fake.calls.lastFilter.assignedById, 2);
  const snapshot = service.getAnalytics({ filters, visitor });
  assert.equal(snapshot.status, 200);
  assert.equal(snapshot.body.kpi.total.count, 1);
  assert.equal(snapshot.body.filters.assigned, 2);
  assert.equal(snapshot.body.access.mode, "employee");
  assert.equal(snapshot.body.access.assignedName, "Тест №10");
  assert.ok(snapshot.body.employees.some((employee) => employee.id === 2));
  assert.equal(snapshot.body.recentDeals[0].assignedName, "Тест №10");
});

test("an invalid employee id is rejected before the portal call", () => {
  const fake = createFakeClient();
  const service = makeService(fake);

  const result = service.getAnalytics({
    filters: { preset: "7d", assigned: "not-a-user" },
    visitor,
  });

  assert.equal(result.status, 400);
  assert.equal(result.body.kind, "invalid_filters");
  assert.equal(fake.calls.aggregate, 0);
});

test("a funnel filter is passed to the deals query", async () => {
  const fake = createFakeClient();
  const service = makeService(fake);

  const result = service.getAnalytics({
    filters: { preset: "30d", categoryId: 7 },
    visitor,
  });
  await result.done;

  assert.equal(fake.calls.lastFilter.categoryId, 7);
  const snapshot = service.getAnalytics({ filters: { preset: "30d", categoryId: 7 }, visitor });
  assert.equal(snapshot.body.kpi.total.count, 2);
});

test("a portal error without data is an error state, never zeroes", async () => {
  const fake = createFakeClient();
  fake.setFailure({ kind: "access_denied", status: 403, message: "Access denied" });
  const service = makeService(fake);

  const first = service.getAnalytics({ filters: { preset: "today" }, visitor });
  assert.equal(first.status, 202);
  await first.done;

  const failed = service.getAnalytics({ filters: { preset: "today" }, visitor });
  assert.equal(failed.status, 403);
  assert.equal(failed.body.kind, "access_denied");
  assert.match(failed.body.error, /доступ/i);
  assert.equal(failed.body.kpi, undefined);
});

test("a 403 refresh drops the snapshot and dictionaries of that session", async () => {
  const fake = createFakeClient();
  const service = makeService(fake);

  await service.getAnalytics({ filters: { preset: "today" }, visitor }).done;
  assert.equal(service.getAnalytics({ filters: { preset: "today" }, visitor }).status, 200);
  assert.equal(fake.calls.categories, 1);

  fake.setFailure({ kind: "access_denied", status: 403, message: "Access denied" });
  await service.getAnalytics({ filters: { preset: "today" }, visitor, force: true }).done;

  const denied = service.getAnalytics({ filters: { preset: "today" }, visitor });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.kind, "access_denied");
  assert.equal(denied.body.kpi, undefined);

  const otherFilter = service.getAnalytics({ filters: { preset: "7d" }, visitor });
  assert.equal(otherFilter.body.kpi, undefined);
  await otherFilter.done;
  assert.equal(fake.calls.categories, 2);

  fake.setFailure(null);
  nowValue = new Date("2026-12-07T09:31:00.000Z");
  const rebuilt = service.getAnalytics({ filters: { preset: "today" }, visitor, force: true });
  await rebuilt.done;
  const ok = service.getAnalytics({ filters: { preset: "today" }, visitor });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.kpi.open.count, 2);
  assert.equal(fake.calls.categories, 3);
});

test("stale data survives a later timeout with an honest warning", async () => {
  const fake = createFakeClient();
  const service = makeService(fake);

  await service.getAnalytics({ filters: { preset: "today" }, visitor }).done;
  fake.setFailure({ kind: "timeout", status: 504, message: "portal timed out" });
  const refresh = service.getAnalytics({ filters: { preset: "today" }, visitor, force: true });
  await refresh.done;

  const stale = service.getAnalytics({ filters: { preset: "today" }, visitor });
  assert.equal(stale.status, 200);
  assert.equal(stale.body.kpi.open.count, 2);
  assert.match(stale.body.meta.warning, /отвечает дольше обычного/i);
});

test("an aggregation limit from the portal is reported as 422", async () => {
  const fake = createFakeClient();
  fake.setFailure({ kind: "aggregation_limit", status: 422, message: "AGGREGATION_LIMIT_EXCEEDED" });
  const service = makeService(fake);

  const first = service.getAnalytics({ filters: { preset: "30d" }, visitor });
  await first.done;
  const failed = service.getAnalytics({ filters: { preset: "30d" }, visitor });

  assert.equal(failed.status, 422);
  assert.equal(failed.body.kind, "aggregation_limit");
  assert.match(failed.body.error, /сузьте период/i);
});

test("a missing user profile degrades one row instead of failing the dashboard", async () => {
  const fake = createFakeClient();
  fake.client.fetchUsers = async () => users.filter((user) => user.id !== 99);
  const service = makeService(fake);

  const result = service.getAnalytics({ filters: { preset: "today" }, visitor });
  await result.done;
  const snapshot = service.getAnalytics({ filters: { preset: "today" }, visitor });

  const row = snapshot.body.recentDeals.find((deal) => deal.id === 5);
  assert.equal(row.assignedName, "Пользователь не найден");
  assert.equal(snapshot.status, 200);
});

test("an expired visitor session is reported without falling back to the owner", async () => {
  const fake = createFakeClient();
  fake.setSessionFail(true);
  const service = makeService(fake);

  const first = service.getAnalytics({ filters: { preset: "today" }, visitor });
  await first.done;
  const failed = service.getAnalytics({ filters: { preset: "today" }, visitor });

  assert.equal(failed.status, 401);
  assert.equal(failed.body.kind, "session_expired");
  assert.equal(fake.calls.usersMe, 0);
});

test("a request without a session is refused with 401", async () => {
  const fake = createFakeClient();
  const service = makeService(fake);

  const result = service.getAnalytics({ filters: { preset: "today" }, visitor: { userId: "42" } });
  assert.equal(result.status, 401);
  assert.equal(result.body.kind, "auth_required");
  assert.equal(fake.calls.me, 0);
  assert.equal(fake.calls.aggregate, 0);
});

test("a missing key blocks analytics with a clear state", async () => {
  const fake = createFakeClient();
  const service = makeService(fake, { keyPresent: false });

  const result = service.getAnalytics({ filters: { preset: "today" }, visitor });

  assert.equal(result.status, 503);
  assert.equal(result.body.kind, "no_key");
  assert.equal(fake.calls.me, 0);
});

test("invalid custom periods are rejected before any portal call", async () => {
  const fake = createFakeClient();
  const service = makeService(fake);

  const result = service.getAnalytics({
    filters: { preset: "custom", from: "2026-12-10", to: "2026-12-01" },
    visitor,
  });

  assert.equal(result.status, 400);
  assert.equal(result.body.kind, "invalid_filters");
  assert.equal(fake.calls.me, 0);
});

test("the period uses the timezone from the visitor profile", async () => {
  const fake = createFakeClient({ timeZone: "Asia/Yekaterinburg" });
  const service = makeService(fake);

  const result = service.getAnalytics({ filters: { preset: "today" }, visitor });
  await result.done;
  const snapshot = service.getAnalytics({ filters: { preset: "today" }, visitor });

  assert.match(snapshot.body.period.fromIso, /\+05:00$/);
  assert.equal(snapshot.body.period.timeZone, "Asia/Yekaterinburg");
});

test("visitor identity is cached per token and expires after ten minutes", async () => {
  const fake = createFakeClient();
  const service = makeService(fake);

  await service.getAnalytics({ filters: { preset: "today" }, visitor }).done;
  await service.getAnalytics({ filters: { preset: "today" }, visitor, force: true }).done;
  assert.equal(fake.calls.me, 1);

  nowValue = new Date("2026-12-07T09:45:00.000Z");
  await service.getAnalytics({ filters: { preset: "today" }, visitor, force: true }).done;
  assert.equal(fake.calls.me, 2);
});

test("funnel dictionaries are cached per visitor and never leak across employees", async () => {
  const fake = createFakeClient();
  const service = createAnalyticsService({
    clientFactory: (current) => ({
      ...fake.client,
      async fetchCategories() {
        const name = current.authorization === "Bearer token-a" ? "Воронка A" : "Воронка B";
        return [{ id: current.authorization === "Bearer token-a" ? 0 : 7, name, sort: 0 }];
      },
      async fetchStages(categoryId) {
        return [{ statusId: `S${categoryId}`, name: `Этап ${categoryId}`, sort: 10, semantics: null, color: "#111111" }];
      },
    }),
    config: { keyPresent: true, portalDomain: "b24.example", dictionariesTtlMs: 600_000 },
    now: () => nowValue,
  });

  const visitorA = { authorization: "Bearer token-a", userId: "42" };
  const visitorB = { authorization: "Bearer token-b", userId: "7" };

  await service.getAnalytics({ filters: { preset: "today" }, visitor: visitorA }).done;
  await service.getAnalytics({ filters: { preset: "today" }, visitor: visitorB }).done;

  const snapshotA = service.getAnalytics({ filters: { preset: "today" }, visitor: visitorA });
  const snapshotB = service.getAnalytics({ filters: { preset: "today" }, visitor: visitorB });

  assert.equal(snapshotA.body.categories[0].name, "Воронка A");
  assert.equal(snapshotB.body.categories[0].name, "Воронка B");
});

test("legacy owner configuration cannot let a visitor read deals", () => {
  const fake = createFakeClient();
  const service = makeService(fake, { allowOwnerMode: true });
  const colleague = { userId: "7", name: "Коллега" };

  const failed = service.getAnalytics({ filters: { preset: "today" }, visitor: colleague });
  assert.equal(failed.status, 401);
  assert.equal(failed.body.kind, "auth_required");
  assert.equal(fake.calls.usersMe, 0);
  assert.equal(fake.calls.aggregate, 0);
});
