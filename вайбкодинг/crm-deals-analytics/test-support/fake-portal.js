import { randomUUID } from "node:crypto";
// Shared fake portal for local integration and browser checks.
import http from "node:http";

const CATEGORIES = [
  { id: 0, name: "Квалификационная воронка", sort: 0, isDefault: true },
  { id: 2, name: "Отдел продаж", sort: 20, isDefault: false },
  { id: 7, name: "Тендеры", sort: 70, isDefault: false },
];

const USERS = [
  { id: 42, name: "Тест", lastName: "№2", timeZone: "Europe/Moscow", isAdmin: false },
  { id: 7, name: "Тест", lastName: "№4", timeZone: "Europe/Moscow", isAdmin: true },
  { id: 12, name: "Тест", lastName: "№6", timeZone: "Europe/Moscow", isAdmin: false },
  { id: 18, name: "Тест", lastName: "№8", timeZone: "Europe/Moscow", isAdmin: false },
];

const TOKENS = new Map([
  [
    randomUUID(),
    {
      userId: 42,
      name: "Тест",
      lastName: "№2",
      timeZone: "Europe/Moscow",
      isAdmin: false,
      canSee: (row) => Number(row.assignedById) === 42,
    },
  ],
  [
    randomUUID(),
    {
      userId: 7,
      name: "Тест",
      lastName: "№4",
      timeZone: "Europe/Moscow",
      isAdmin: true,
      canSee: () => true,
    },
  ],
]);

export function fixtureAuthorization(id) {
  for (const [token, profile] of TOKENS) {
    if (profile.userId === id) return `Bearer ${token}`;
  }
  throw new Error("Missing test profile");
}

function processStatus(statusId, name, sort, color) {
  return { statusId, name, sort, color, semantics: null, extra: { SEMANTICS: "process" } };
}

function closedStatus(statusId, name, sort, color, semantics) {
  return { statusId, name, sort, color, semantics };
}

const STATUSES = {
  DEAL_STAGE: [
    processStatus("NEW", "Новая", 10, "#2f80ed"),
    processStatus("PREPARATION", "Подготовка", 20, "#2fb8d9"),
    processStatus("EXECUTING", "В работе", 30, "#8b5cf6"),
    closedStatus("WON", "Сделка выиграна", 40, "#0f9d6a", "S"),
    closedStatus("LOSE", "Сделка проиграна", 50, "#cf3f57", "F"),
  ],
  DEAL_STAGE_2: [
    processStatus("C2:NEW", "Новая", 10, "#2f80ed"),
    processStatus("C2:PREPARATION", "Квалификация", 20, "#2fb8d9"),
    processStatus("C2:EXECUTING", "Переговоры", 30, "#8b5cf6"),
    closedStatus("C2:WON", "Успешно", 40, "#0f9d6a", "S"),
    closedStatus("C2:LOSE", "Отказ", 50, "#cf3f57", "F"),
  ],
  DEAL_STAGE_7: [
    processStatus("C7:NEW", "Новый тендер", 10, "#2f80ed"),
    processStatus("C7:PREPARATION", "Заявка подана", 20, "#2fb8d9"),
    processStatus("C7:EXECUTING", "Рассмотрение", 30, "#8b5cf6"),
    closedStatus("C7:WON", "Тендер выигран", 40, "#0f9d6a", "S"),
    closedStatus("C7:LOSE", "Тендер проигран", 50, "#cf3f57", "F"),
  ],
};

const DEALS = [
  deal(101, "Тестовая сделка 101", 0, "EXECUTING", 420000, "RUB", 42, "2026-12-06T09:24:00.000Z"),
  deal(102, "Тестовая сделка 102", 2, "C2:PREPARATION", 5100, "USD", 7, "2026-12-06T07:10:00.000Z"),
  deal(103, "Тестовая сделка 103", 7, "C7:EXECUTING", 1200000, "RUB", 12, "2026-12-05T15:42:00.000Z"),
  deal(104, "Тестовая сделка 104", 0, "NEW", 120000, "RUB", 18, "2026-12-05T11:18:00.000Z"),
  deal(105, "Тестовая сделка 105", 2, "C2:EXECUTING", 240000, "RUB", 42, "2026-12-04T16:03:00.000Z"),
  deal(106, "Тестовая сделка 106", 7, "C7:NEW", 860000, "RUB", 7, "2026-12-04T10:32:00.000Z"),
  deal(107, "Тестовая сделка 107", 0, "PREPARATION", 3000, "USD", 12, "2026-12-03T13:51:00.000Z"),
  deal(108, "Тестовая сделка 108", 2, "C2:NEW", 90000, "RUB", 18, "2026-12-02T08:25:00.000Z"),
  deal(109, "Тестовая сделка 109", 7, "C7:PREPARATION", 640000, "RUB", 42, "2026-12-01T17:40:00.000Z"),
  deal(110, "Тестовая сделка 110", 0, "EXECUTING", 380000, "RUB", 7, "2026-11-30T12:12:00.000Z"),
  deal(111, "Тестовая сделка 111", 2, "C2:PREPARATION", 5000, "USD", 42, "2026-11-29T09:07:00.000Z"),
  deal(112, "Тестовая сделка 112", 7, "C7:NEW", 980000, "RUB", 12, "2026-11-28T14:48:00.000Z"),
  deal(113, "Тестовая сделка 113", 0, "WON", 250000, "RUB", 42, "2026-11-27T10:11:00.000Z"),
  deal(114, "Тестовая сделка 114", 2, "C2:WON", 500000, "RUB", 7, "2026-11-26T16:26:00.000Z"),
  deal(115, "Тестовая сделка 115", 7, "C7:WON", 1200000, "RUB", 42, "2026-11-25T11:55:00.000Z"),
  deal(116, "Тестовая сделка 116", 0, "WON", 180000, "RUB", 18, "2026-11-24T08:40:00.000Z"),
  deal(117, "Тестовая сделка 117", 2, "C2:EXECUTING", 150000, "", 999, "2026-12-06T08:30:00.000Z"),
  deal(118, "Тестовая сделка 118", 0, "LOSE", 75000, "RUB", 12, "2026-11-20T09:15:00.000Z"),
  deal(119, "Тестовая сделка 119", 2, "C2:LOSE", 190000, "RUB", 18, "2026-11-18T15:00:00.000Z"),
  deal(120, "Тестовая сделка 120", 7, "C7:LOSE", 450000, "RUB", 7, "2026-11-15T10:30:00.000Z"),
];

function deal(id, title, categoryId, stageId, amount, currency, assignedById, createdAt) {
  return { id, title, categoryId, stageId, opportunity: amount, currencyId: currency, assignedById, createdAt };
}

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return {};
  }
}

function delay(ms = 35) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function authProfile(req) {
  const header = String(req.headers.authorization || "");
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match ? TOKENS.get(match[1]) || null : null;
}

function page(rows, limit, offset) {
  const start = Math.max(0, Number(offset) || 0);
  const size = Math.max(1, Math.min(200, Number(limit) || 50));
  return { rows: rows.slice(start, start + size), hasMore: start + size < rows.length };
}

function inCreatedRange(dealRow, filter) {
  const range = filter?.createdAt;
  if (!range || typeof range !== "object") return true;
  const created = new Date(dealRow.createdAt).getTime();
  if (range.$gte && created < new Date(range.$gte).getTime()) return false;
  if (range.$lt && created >= new Date(range.$lt).getTime()) return false;
  return true;
}

function semanticsOfDeal(row) {
  const entityId = Number(row.categoryId) === 0 ? "DEAL_STAGE" : `DEAL_STAGE_${row.categoryId}`;
  const status = (STATUSES[entityId] || []).find((item) => item.statusId === row.stageId);
  if (!status) return null;
  if (status.semantics) return status.semantics;
  const extra = status.extra?.SEMANTICS;
  if (extra === "success") return "S";
  if (extra === "failure" || extra === "apology") return "F";
  if (extra === "process") return "P";
  return null;
}

function groupValue(row, field) {
  if (field === "categoryId") return Number(row.categoryId) || 0;
  if (field === "stageId") return row.stageId;
  if (field === "stageSemanticId") return semanticsOfDeal(row);
  if (field === "currency") return row.currencyId || "";
  if (field === "assignedById") return Number(row.assignedById) || 0;
  return row[field] ?? null;
}

export function createFakePortal({ apiKey = "test-key", appKey = null } = {}) {
  const server = http.createServer(async (req, res) => {
    const presentedKey = String(req.headers["x-api-key"] || "");
    const profile = authProfile(req);
    if (profile) {
      if (!appKey || presentedKey !== appKey) {
        json(res, 403, {
          error: { code: "SESSION_APP_MISMATCH", message: "x-api-key is not the key of the session app" },
        });
        return;
      }
    } else if (presentedKey !== apiKey) {
      json(res, 401, { error: { code: "INVALID_API_KEY", message: "bad key" } });
      return;
    }

    const url = new URL(req.url, "http://localhost");
    await delay();

    if (req.method === "GET" && url.pathname === "/v1/categories/2") {
      json(res, 200, { data: CATEGORIES });
      return;
    }

    if (req.method === "POST" && url.pathname === "/v1/statuses/search") {
      const body = await readBody(req);
      const entityId = String(body?.filter?.entityId || "");
      const rows = STATUSES[entityId] || [];
      json(res, 200, { data: rows, meta: { hasMore: false } });
      return;
    }

    if (req.method === "POST" && url.pathname === "/v1/deals/search") {
      const body = await readBody(req);
      const filter = body?.filter || {};
      const profile = authProfile(req);
      const categoryId = filter.categoryId === undefined ? null : Number(filter.categoryId);
      const assignedById = filter.assignedById === undefined ? null : Number(filter.assignedById);
      const rows = DEALS.filter((row) => {
        if (!inCreatedRange(row, filter)) return false;
        if (profile && !profile.canSee(row)) return false;
        if (categoryId !== null && Number(row.categoryId) !== categoryId) return false;
        if (assignedById !== null && Number(row.assignedById) !== assignedById) return false;
        return true;
      }).sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)));
      const paged = page(rows, body?.limit, body?.offset);
      json(res, 200, { data: paged.rows, meta: { total: rows.length, hasMore: paged.hasMore } });
      return;
    }

    if (req.method === "POST" && url.pathname === "/v1/deals/aggregate") {
      const body = await readBody(req);
      const filter = body?.filter || {};
      const profile = authProfile(req);
      const categoryId = filter.categoryId === undefined ? null : Number(filter.categoryId);
      const assignedById = filter.assignedById === undefined ? null : Number(filter.assignedById);
      const rows = DEALS.filter((row) => {
        if (!inCreatedRange(row, filter)) return false;
        if (profile && !profile.canSee(row)) return false;
        if (categoryId !== null && Number(row.categoryId) !== categoryId) return false;
        if (assignedById !== null && Number(row.assignedById) !== assignedById) return false;
        return true;
      });
      const fields = Array.isArray(body?.groupBy) ? body.groupBy : body?.groupBy ? [body.groupBy] : [];
      const buckets = new Map();
      for (const row of rows) {
        const values = fields.map((field) => groupValue(row, field));
        const key = JSON.stringify(values);
        if (!buckets.has(key)) buckets.set(key, { values, count: 0, sum: 0 });
        const bucket = buckets.get(key);
        bucket.count += 1;
        bucket.sum += Number(row.opportunity) || 0;
      }
      const groups = [...buckets.values()].map((bucket) => {
        const group = { count: bucket.count, aggregates: { amount: { sum: bucket.sum } } };
        fields.forEach((field, index) => {
          group[field] = bucket.values[index];
        });
        return group;
      });
      json(res, 200, {
        data: {
          count: rows.length,
          aggregates: { amount: { sum: rows.reduce((sum, row) => sum + (Number(row.opportunity) || 0), 0) } },
          groups,
          meta: {
            totalRecords: rows.length,
            recordsProcessed: rows.length,
            truncated: false,
            groupTotal: groups.length,
            groupsTruncated: false,
          },
        },
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/v1/users") {
      const paged = page(USERS, url.searchParams.get("limit"), url.searchParams.get("offset"));
      json(res, 200, { data: paged.rows, meta: { hasMore: paged.hasMore, total: USERS.length } });
      return;
    }

    if (req.method === "GET" && url.pathname === "/v1/users/me") {
      const profile = authProfile(req);
      const user = profile ? USERS.find((row) => row.id === profile.userId) : USERS[0];
      json(res, 200, { data: user });
      return;
    }

    if (req.method === "GET" && url.pathname === "/v1/me") {
      const profile = authProfile(req);
      json(res, 200, {
        data: {
          currentUser: profile
            ? {
                bitrixUserId: String(profile.userId),
                name: `${profile.name} ${profile.lastName}`.trim(),
                timeZone: profile.timeZone,
                isAdmin: profile.isAdmin,
              }
            : null,
        },
      });
      return;
    }

    const userMatch = /^\/v1\/users\/(\d+)$/.exec(url.pathname);
    if (req.method === "GET" && userMatch) {
      const user = USERS.find((row) => row.id === Number(userMatch[1]));
      if (user) json(res, 200, { data: user });
      else json(res, 404, { error: { code: "NOT_FOUND", message: "user not found" } });
      return;
    }

    json(res, 404, { error: { code: "ROUTE_NOT_FOUND", message: "not found" } });
  });

  return {
    server,
    listen(port = 0) {
      return new Promise((resolve, reject) => {
        const onError = (error) => {
          server.off("listening", onListening);
          reject(error);
        };
        const onListening = () => {
          server.off("error", onError);
          resolve(server.address().port);
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(port, "127.0.0.1");
      });
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
