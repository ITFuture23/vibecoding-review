import { test } from "node:test";
import assert from "node:assert/strict";
import { getConfig } from "../src/env.js";
import { createAnalyticsService } from "../src/service.js";
import { createPortalClient } from "../src/portal.js";

function fixture() {
  const calls = [];
  let time = Date.UTC(2026, 11, 7, 12);
  const overrides = new Map();
  const client = createPortalClient({
    baseUrl: "https://portal.invalid/v1", apiKey: "fixture", authorization: "fixture",
    sleepImpl: async () => {}, logger: {},
    async fetchImpl(url, options) {
      const path = new URL(url).pathname;
      const body = JSON.parse(options.body || "{}");
      let tag = path;
      if (path === "/v1/statuses/search") tag = body.filter.entityId;
      if (path === "/v1/deals/aggregate") tag = body.groupBy === "assignedById" ? "assignees" : "stages";
      calls.push({ tag, path, body, method: options.method });
      const data = {
        "/v1/me": { currentUser: { bitrixUserId: "1" } },
        "/v1/users/me": { id: 1, timeZone: "UTC" },
        "/v1/categories/2": [{ id: 0 }, { id: 7 }],
        DEAL_STAGE: [{ statusId: "NEW", semantics: "P" }, { statusId: "WON", semantics: "S" }],
        DEAL_STAGE_7: [{ statusId: "C7:NEW", semantics: "P" }],
        stages: { count: 15, groups: [
          { categoryId: 0, stageId: "NEW", stageSemanticId: "P", currency: "RUB",
            count: 12, aggregates: { amount: { sum: 1200 } } },
          { categoryId: 0, stageId: "WON", stageSemanticId: "S", currency: "RUB",
            count: 3, aggregates: { amount: { sum: 600 } } }
        ], meta: { truncated: false } },
        assignees: { count: 15, groups: [{ assignedById: 2, count: 15 }], meta: { truncated: false } },
        "/v1/deals/search": Array.from({ length: Math.min(body.limit ?? 1, 15) },
          (_, i) => ({ id: i + 1, categoryId: 0, stageId: "NEW", assignedById: 2, currency: "RUB" })),
        "/v1/users": [{ id: 1 }],
        "/v1/users/2": { id: 2 },
      }[tag];
      if (overrides.has(tag)) return overrides.get(tag)(data);
      if (!data) return Response.json({ error: { code: "NOT_FOUND" } }, { status: 404 });
      return Response.json({ data });
    }
  });
  const service = createAnalyticsService({
    config: { keyPresent: true }, clientFactory: () => client, logger: {}, now: () => new Date(time)
  });
  function read({ force = false, user = "A", preset = "30d" } = {}) {
    return service.getAnalytics({ visitor: { authorization: user }, filters: { preset, limit: 10 }, force });
  }
  async function run(options = {}) {
    await read(options).done;
    return read({ ...options, force: false });
  }
  function fail(tag, status, code) {
    overrides.set(tag, () => Response.json({ error: { code } }, { status }));
  }
  return { calls, overrides, read, run, fail, expire: () => { time += 11 * 60_000; } };
}

function assertClosed(result) {
  assert.ok([401, 403].includes(result.status), "После отказа получен HTTP " + result.status);
  for (const key of ["recentDeals", "kpi", "stages", "categories", "employees", "identity"]) {
    assert.ok(!(key in result.body), "В ответе осталось поле " + key);
  }
}

test("30 дней, две группировки, одна страница из 10 сделок, KPI по всем 15", async () => {
  const f = fixture();
  const { status, body } = await f.run();
  assert.equal(status, 200);
  const agg = f.calls.filter(c => c.path === "/v1/deals/aggregate");
  assert.equal(agg.length, 2);
  assert.ok(agg.every(c => c.method === "POST" && c.body.groupBy));
  const search = f.calls.filter(c => c.path === "/v1/deals/search");
  assert.equal(search.length, 1);
  const recent = search[0].body;
  assert.equal(recent.limit, 10);
  assert.ok(recent.select.includes("title") && recent.select.includes("amount"));
  assert.equal(recent.offset ?? 0, 0);
  assert.deepEqual(recent.filter, agg[0].body.filter);
  assert.deepEqual(recent.filter, agg[1].body.filter);
  assert.equal(body.kpi.total.count, 15);
  assert.equal(body.kpi.open.byCurrency[0].amount, 1200);
  assert.equal(body.kpi.won.count, 3);
  assert.equal(body.kpi.avgCheck.byCurrency[0].amount, 200);
  assert.equal(body.recentDeals.length, 10);
});

for (const [tag, status, code] of [
  ["stages", 403, "BITRIX_ACCESS_DENIED"],
  ["/v1/deals/search", 401, "SESSION_EXPIRED"],
  ["/v1/categories/2", 403, "SCOPE_DENIED"],
  ["/v1/users", 403, "SCOPE_DENIED"],
  ["DEAL_STAGE_7", 403, "BITRIX_ACCESS_DENIED"],
  ["/v1/users/me", 401, "SESSION_EXPIRED"],
  ["/v1/users/2", 403, "SCOPE_DENIED"],
  ["stages", 401, "MISSING_API_KEY"],
]) {
  test("После обновления " + tag + " → " + status + " " + code + " отчёт недоступен", async () => {
    const f = fixture();
    assert.equal((await f.run()).status, 200);
    f.expire();
    f.fail(tag, status, code);
    const result = await f.run({ force: true });
    assert.ok(f.calls.filter(c => c.tag === tag).length >= 2, "Отказ не был вызван");
    assertClosed(result);
  });
}

test("403 удаляет другой прогретый фильтр и справочники только текущей сессии", async () => {
  const f = fixture();
  await f.run();
  await f.run({ preset: "7d" });
  await f.run({ user: "B" });
  const before = f.calls.length;
  f.fail("stages", 403, "BITRIX_ACCESS_DENIED");
  assertClosed(await f.run({ force: true }));
  assert.equal(f.read({ user: "B" }).status, 200);
  f.overrides.clear();
  const other = f.read({ preset: "7d" });
  assert.equal(other.status, 202);
  assert.ok(!other.body.kpi);
  await other.done;
  for (const tag of ["/v1/me", "/v1/categories/2", "/v1/users"]) {
    assert.ok(f.calls.slice(before).some(c => c.tag === tag), "Нет повторной загрузки " + tag);
  }
});

test("После 403 в ответе нет прежнего количества сделок или времени отчёта", async () => {
  const f = fixture();
  await f.run();
  f.fail("stages", 403, "BITRIX_ACCESS_DENIED");
  const r = await f.run({ force: true });
  assertClosed(r);
  assert.equal(r.body.meta?.totalDeals ?? null, null);
  assert.equal(r.body.meta?.updatedAt ?? null, null);
});

test("Запоздалый результат другого фильтра не восстанавливает отчёт или справочник после 403", async () => {
  const f = fixture();
  await f.run();
  f.expire();
  let release, started;
  const ready = new Promise(resolve => { started = resolve; });
  const hold = new Promise(resolve => { release = resolve; });
  f.overrides.set("/v1/users", async data => {
    started();
    await hold;
    return Response.json({ data });
  });
  const pending = f.read({ preset: "7d" });
  await ready;
  f.fail("stages", 403, "BITRIX_ACCESS_DENIED");
  assertClosed(await f.run({ force: true }));
  f.overrides.clear();
  release();
  await pending.done;
  const before = f.calls.length;
  const retry = f.read({ preset: "7d" });
  assert.equal(retry.status, 202);
  assert.equal(retry.body.kpi, undefined);
  await retry.done;
  assert.ok(f.calls.slice(before).some(call => call.tag === "/v1/users"));
});

test("Один повтор после восстановления доступа запускает опрос, без повторного 403", async () => {
  const f = fixture();
  await f.run();
  f.fail("stages", 403, "BITRIX_ACCESS_DENIED");
  assertClosed(await f.run({ force: true }));
  f.overrides.clear();
  const retry = f.read({ force: true });
  await retry.done;
  assert.equal(f.read().status, 200);
  assert.equal(retry.status, 202, "Браузер должен дождаться окончания повторной загрузки");
});

test("Параллельные ответы 503, затем 403. Отказ имеет приоритет", async () => {
  const f = fixture();
  await f.run();
  f.fail("stages", 503, "TEMPORARY_FAILURE");
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  f.overrides.set("/v1/deals/search", async () => {
    await pending;
    return Response.json({ error: { code: "BITRIX_ACCESS_DENIED" } }, { status: 403 });
  });
  const op = f.read({ force: true });
  await new Promise(resolve => setImmediate(resolve));
  release();
  await op.done;
  await new Promise(resolve => setImmediate(resolve));
  assertClosed(f.read());
});

for (const tag of ["stages", "assignees"]) {
  test("Усечение " + tag + " видно пользователю", async () => {
    const f = fixture();
    f.overrides.set(tag, d => Response.json({ data: { ...d, meta: { truncated: true } } }));
    const r = await f.run();
    assert.equal(r.status, 200);
    assert.ok(r.body.meta.truncated || r.body.warnings.messages.length > 0, "Предупреждения нет");
  });
}

test("Лимит агрегации без снимка возвращает 422 с подсказкой", async () => {
  const f = fixture();
  f.fail("stages", 422, "AGGREGATION_LIMIT_EXCEEDED");
  const r = await f.run();
  assert.equal(r.status, 422);
  assert.match(r.body.error, /период|воронк/i);
});

test("При лимите агрегации с готовым снимком возвращается 422 без старых данных", async () => {
  const f = fixture();
  await f.run();
  f.fail("stages", 422, "AGGREGATION_LIMIT_EXCEEDED");
  const r = await f.run({ force: true });
  assert.equal(r.status, 422);
  assert.equal(r.body.code, "AGGREGATION_LIMIT_EXCEEDED");
  assert.equal(r.body.kpi, undefined);
});

for (const timeout of [false, true]) {
  test((timeout ? "Таймаут" : "503") + " допускает старый отчёт с датой и предупреждением", async () => {
    const f = fixture();
    const first = await f.run();
    f.expire();
    if (timeout) f.overrides.set("stages", () => { throw new DOMException("timeout", "AbortError"); });
    else f.fail("stages", 503, "TEMPORARY_FAILURE");
    const r = await f.run({ force: true });
    assert.equal(r.status, 200);
    assert.equal(r.body.meta.updatedAt, first.body.meta.updatedAt);
    assert.ok(r.body.meta.warning);
    assert.equal(r.body.kpi.total.count, 15);
  });
}

for (const value of [undefined, "true"]) {
  test("В production без сессии нужен 401, ALLOW_OWNER_MODE=" + (value ?? "не задан"), () => {
    const config = getConfig({ NODE_ENV: "production", ALLOW_OWNER_MODE: value,
      BITRIX_API_BASE_URL: "https://portal.invalid/v1", BITRIX_API_KEY: "fixture" });
    const service = createAnalyticsService({ config, logger: {}, clientFactory: () => ({}) });
    assert.equal(service.getAnalytics({ visitor: {} }).status, 401);
  });
}

test("Без ключа и сессии проверка сотрудника тоже должна вернуть 401", () => {
  const config = getConfig({ NODE_ENV: "production" });
  const service = createAnalyticsService({ config, logger: {}, clientFactory: () => ({}) });
  assert.equal(service.getAnalytics({ visitor: {} }).status, 401);
});
