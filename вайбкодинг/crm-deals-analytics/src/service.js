import { createHash } from "node:crypto";

import { aggregateDeals, buildStageCatalog } from "./analytics.js";
import { HTTP_BY_KIND, PortalError, failureText } from "./portal.js";
import { InvalidPeriodError, isDateString, normalizeTimeZone, resolvePeriod } from "./time.js";

const PRESETS = new Set(["today", "7d", "30d", "month", "prevmonth", "custom"]);
const LIMITS = [10, 15, 20];
const IDENTITY_TTL_MS = 10 * 60_000;
const ERROR_RETRY_MS = 5000;

function errorStatus(error) {
  // The actual refusal takes precedence over code mappings (e.g. MISSING_API_KEY).
  if (error?.status === 401 || error?.status === 403) return error.status;
  return HTTP_BY_KIND[error?.kind] || 502;
}

function isAccessError(error) {
  const status = errorStatus(error);
  return status === 401 || status === 403;
}

function temporaryFailure(error) {
  if (isAccessError(error) || error?.kind === "aggregation_limit") return false;
  return error?.kind === "timeout" || error?.kind === "unreachable" ||
    (error?.status >= 500 && error.status < 600);
}

// Reject immediately on denial. A faster transient failure must wait for the other
// reads, otherwise a later 401/403 would never reach the session invalidation path.
async function readReport(tasks) {
  const results = await Promise.all(tasks.map(async (task) => {
    try {
      return { value: await task() };
    } catch (error) {
      if (isAccessError(error)) throw error;
      return { error };
    }
  }));
  const failures = results.filter((result) => "error" in result);
  if (failures.length) {
    const failure = failures.find(({ error }) => error?.kind === "aggregation_limit")
      || failures.find(({ error }) => !temporaryFailure(error)) || failures[0];
    throw failure.error;
  }
  return results.map(({ value }) => value);
}

export class InvalidFiltersError extends Error {
  constructor(message) {
    super(message);
    this.name = "InvalidFiltersError";
    this.code = "INVALID_FILTERS";
  }
}

function hashToken(token) {
  return createHash("sha256").update(String(token)).digest("hex");
}

function adminFlag(...values) {
  for (const value of values) {
    if (value === true) return true;
    if (value === false) return false;
  }
  return null;
}

function displayName(user) {
  return [user?.name, user?.lastName, user?.secondName]
    .filter((part) => typeof part === "string" && part.trim())
    .map((part) => part.trim())
    .join(" ");
}

function avatarOf(user) {
  if (!user || typeof user !== "object") return null;
  const candidates = [
    user.personalPhoto,
    user.personalPhotoUrl,
    user.avatar,
    user.avatarUrl,
    user.photo,
    user.photoUrl,
    user.ufFace,
  ];
  for (const candidate of candidates) {
    const value =
      typeof candidate === "string"
        ? candidate
        : candidate && typeof candidate === "object"
          ? candidate.url || candidate.src || candidate.downloadUrl || candidate.value
          : "";
    const raw = typeof value === "string" ? value.trim() : "";
    if (!raw) continue;
    if (/^https:\/\//i.test(raw)) return raw;
    if (/^http:\/\//i.test(raw)) return `https://${raw.slice(7)}`;
    if (/^\/\//.test(raw)) return `https:${raw}`;
    if (raw.startsWith("/")) return raw;
  }
  return null;
}

function sortCategories(categories) {
  return [...categories].sort(
    (left, right) => Number(left.sort ?? left.id) - Number(right.sort ?? right.id) || Number(left.id) - Number(right.id),
  );
}

export function normalizeFilters(input = {}) {
  const preset = typeof input.preset === "string" && input.preset ? input.preset : "30d";
  if (!PRESETS.has(preset)) throw new InvalidFiltersError("Неизвестный период.");

  let from = null;
  let to = null;
  if (preset === "custom") {
    if (!isDateString(input.from) || !isDateString(input.to)) {
      throw new InvalidFiltersError("Укажите корректные даты начала и окончания периода.");
    }
    if (input.from > input.to) {
      throw new InvalidFiltersError("Дата начала не может быть позже даты окончания.");
    }
    from = input.from;
    to = input.to;
  }

  let categoryId = "all";
  if (input.categoryId !== undefined && input.categoryId !== null && input.categoryId !== "" && input.categoryId !== "all") {
    const value = Number(input.categoryId);
    if (!Number.isInteger(value) || value < 0) {
      throw new InvalidFiltersError("Некорректная воронка продаж.");
    }
    categoryId = value;
  }

  let assigned = "all";
  if (input.assigned === "me") {
    assigned = "me";
  } else if (input.assigned !== undefined && input.assigned !== null && input.assigned !== "" && input.assigned !== "all") {
    const value = Number(input.assigned);
    if (!Number.isInteger(value) || value <= 0) {
      throw new InvalidFiltersError("Некорректный ответственный.");
    }
    assigned = value;
  }
  const limitValue = Number(input.limit);
  const limit = LIMITS.includes(limitValue) ? limitValue : 20;

  return { preset, from, to, categoryId, assigned, limit };
}

function filterSignature(filters) {
  return JSON.stringify(filters);
}

export function createAnalyticsService({
  clientFactory,
  config = {},
  now = () => new Date(),
  logger = console,
} = {}) {
  if (typeof clientFactory !== "function") {
    throw new TypeError("clientFactory is required");
  }

  const keyPresent = config.keyPresent !== false;
  const portalDomain = String(config.portalDomain || "");
  const analyticsTtlMs = Number(config.analyticsTtlMs ?? 45_000);
  const dictionariesTtlMs = Number(config.dictionariesTtlMs ?? 10 * 60_000);
  const usersTtlMs = Number(config.usersTtlMs ?? 10 * 60_000);
  const entries = new Map();
  const visitorCaches = new Map();

  function cacheFor(key) {
    // Each build captures this object once. After a purge late writes land only
    // in the detached object, never in the next session's dictionaries.
    const cache = visitorCaches.get(key) || {};
    visitorCaches.delete(key);
    visitorCaches.set(key, cache);
    if (visitorCaches.size > 40) visitorCaches.delete(visitorCaches.keys().next().value);
    return cache;
  }

  async function getIdentity(client, visitor, cache) {
    const cached = cache.identity;
    if (cached && now().getTime() - cached.at < IDENTITY_TTL_MS) return cached.identity;

    const current = (await client.fetchMe())?.currentUser;
    const rawId = String(current?.bitrixUserId ?? "").trim();
    if (!/^\d+$/.test(rawId) || !Number.isSafeInteger(Number(rawId)) || Number(rawId) < 1) {
      throw new PortalError("session_expired", "visitor session has no valid Bitrix24 user id");
    }
    let profile = null;
    try {
      profile = await client.fetchUsersMe();
    } catch (error) {
      if (isAccessError(error)) throw error;
    }
    const identity = {
      userId: Number(rawId),
      name: displayName(profile) || String(current.name || current.fullName || visitor.name || "").trim(),
      avatarUrl: avatarOf(profile) || avatarOf(current),
      timeZone: normalizeTimeZone(profile?.timeZone || current.timeZone || visitor.timeZone || "Europe/Moscow"),
      mode: "visitor",
      isAdmin: adminFlag(profile?.isAdmin, current?.isAdmin, current?.admin),
    };
    cache.identity = { at: now().getTime(), identity };
    return identity;
  }

  async function getDictionaries(client, cache) {
    const cached = cache.dictionaries;
    if (cached && now().getTime() - cached.at < dictionariesTtlMs) {
      return cached.value;
    }

    try {
      const categories = await client.fetchCategories();
      if (!Array.isArray(categories) || categories.length === 0) {
        throw new PortalError("portal_error", "portal returned no deal funnels");
      }

      const statusesByCategory = {};
      const warnings = [];
      for (const category of sortCategories(categories)) {
        const categoryId = Number(category.id);
        if (!Number.isInteger(categoryId) || categoryId < 0) continue;
        try {
          statusesByCategory[categoryId] = await client.fetchStages(categoryId);
        } catch (error) {
          if (isAccessError(error) || categoryId === 0) throw error;
          statusesByCategory[categoryId] = [];
          warnings.push(`Не удалось загрузить стадии воронки «${category.name || categoryId}».`);
        }
      }

      const stages = buildStageCatalog(categories, statusesByCategory);
      if (stages.length === 0) {
        throw new PortalError("portal_error", "portal returned no deal stages");
      }

      const value = { categories, statusesByCategory, stages, warnings };
      cache.dictionaries = { at: now().getTime(), value };
      return value;
    } catch (error) {
      if (cached && temporaryFailure(error)) {
        return {
          ...cached.value,
          warnings: [...cached.value.warnings, failureText(error)],
        };
      }
      throw error;
    }
  }

  async function getUsers(client, cache) {
    const cached = cache.users;
    if (cached && now().getTime() - cached.at < usersTtlMs) {
      return cached.value;
    }

    try {
      const list = await client.fetchUsers();
      const map = new Map();
      for (const user of Array.isArray(list) ? list : []) {
        const id = Number(user?.id);
        if (Number.isInteger(id) && id > 0) map.set(id, user);
      }
      const value = { map, warning: null };
      cache.users = { at: now().getTime(), value };
      return value;
    } catch (error) {
      if (isAccessError(error)) throw error;
      if (cached && temporaryFailure(error)) {
        return { ...cached.value, warning: failureText(error) };
      }
      return { map: new Map(), warning: failureText(error) };
    }
  }

  async function resolveUsers(client, ids, cache) {
    const base = await getUsers(client, cache);
    const wanted = [...new Set(ids.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
    const map = new Map();
    for (const id of wanted) {
      const user = base.map.get(id) || base.map.get(String(id));
      if (user) map.set(id, user);
    }
    const missing = wanted.filter((id) => !map.has(id)).slice(0, 20);

    for (const userId of missing) {
      try {
        const user = await client.fetchUser(userId);
        if (user) map.set(userId, user);
      } catch (error) {
        if (isAccessError(error)) throw error;
      }
    }

    return { map, warning: base.warning };
  }

  function purgeVisitor(key, denied) {
    visitorCaches.delete(key);
    for (const [cacheKey, entry] of entries) {
      if (entry.key !== key) continue;
      entry.data = null;
      entry.at = 0;
      if (entry !== denied) entries.delete(cacheKey);
    }
  }

  async function build({ visitor, filters }, cache) {
    const client = clientFactory(visitor);
    if (!client) throw new PortalError("portal_error", "portal client is unavailable");
    const identity = await getIdentity(client, visitor, cache);
    const period = resolvePeriod(filters, now(), identity.timeZone);
    const dictionary = await getDictionaries(client, cache);

    const dealFilter = {
      createdAt: { $gte: period.fromIso, $lt: period.toIso },
    };
    if (filters.categoryId !== "all") dealFilter.categoryId = filters.categoryId;
    if (filters.assigned === "me") dealFilter.assignedById = identity.userId;
    else if (typeof filters.assigned === "number") dealFilter.assignedById = filters.assigned;

    const [stageAggregate, assigneeAggregate, recentDeals] = await readReport([
      () => client.aggregateDeals(dealFilter, {
        groupBy: ["categoryId", "stageId", "stageSemanticId", "currency"],
        aggregate: [
          { field: "*", function: "count" },
          { field: "amount", function: "sum" },
        ],
      }),
      () => client.aggregateDeals(dealFilter, {
        groupBy: "assignedById",
        aggregate: [{ field: "*", function: "count" }],
      }),
      () => client.fetchRecentDeals(dealFilter, { limit: filters.limit }),
    ]);
    const assignedIds = [
      ...(Array.isArray(assigneeAggregate?.groups) ? assigneeAggregate.groups : []).map((group) =>
        Number(group?.assignedById),
      ),
      ...recentDeals.map((deal) => Number(deal?.assignedById)),
    ].filter((id) => Number.isInteger(id) && id > 0);
    const resolvedUsers = await resolveUsers(client, assignedIds, cache);

    const analytics = aggregateDeals({
      groups: Array.isArray(stageAggregate?.groups) ? stageAggregate.groups : [],
      stages: dictionary.stages,
      categories: dictionary.categories,
      period,
      recentDeals,
      usersById: resolvedUsers.map,
    });

    const messages = [...dictionary.warnings];
    if (resolvedUsers.warning) messages.push(resolvedUsers.warning);
    if (stageAggregate?.truncated) {
      messages.push("Итоги по стадиям и показатели неполные. Сузьте период или выберите воронку.");
    }
    if (assigneeAggregate?.truncated) {
      messages.push("Список ответственных неполный. Сузьте период или выберите воронку.");
    }

    const employees = [...resolvedUsers.map.values()]
      .map((user) => {
        const id = Number(user?.id);
        if (!Number.isInteger(id) || id <= 0) return null;
        const name = [user.name, user.lastName].filter(Boolean).join(" ").trim();
        return { id, name: name || `Сотрудник #${id}`, isAdmin: adminFlag(user.isAdmin, user.admin) };
      })
      .filter(Boolean)
      .sort((left, right) => left.name.localeCompare(right.name, "ru") || left.id - right.id);
    const selectedEmployee =
      typeof filters.assigned === "number"
        ? employees.find((employee) => employee.id === filters.assigned) || null
        : null;

    const data = {
      ...analytics,
      categories: sortCategories(dictionary.categories).map((category) => ({
        id: Number(category.id),
        name: String(category.name || `Воронка ${category.id}`),
        isDefault: Boolean(category.isDefault),
      })),
      employees,
      portal: { domain: portalDomain || null },
      identity: {
        id: identity.userId,
        name: identity.name,
        avatarUrl: identity.avatarUrl || null,
        timeZone: identity.timeZone,
        mode: identity.mode,
        isAdmin: identity.isAdmin,
      },
      access: {
        source: "bitrix24_user_session",
        mode: filters.assigned === "me" ? "self" : typeof filters.assigned === "number" ? "employee" : "portal_acl",
        userId: identity.userId,
        isAdmin: identity.isAdmin,
        assignedId: typeof filters.assigned === "number" ? filters.assigned : null,
        assignedName: selectedEmployee?.name || null,
      },
      filters: {
        preset: filters.preset,
        categoryId: filters.categoryId,
        assigned: filters.assigned,
        limit: filters.limit,
      },
      warnings: {
        ...analytics.warnings,
        messages,
      },
    };
    return {
      data,
      at: now().getTime(),
      truncated: Boolean(stageAggregate?.truncated || assigneeAggregate?.truncated),
      totalDeals: Number(stageAggregate?.count) || 0,
    };
  }

  function startBuild(entry, context) {
    const { cacheKey } = context;
    entry.error = null;
    entry.errorAt = null;
    entry.building = true;
    entry.promise = (async () => {
      try {
        const result = await build(context, cacheFor(entry.key));
        if (entries.get(cacheKey) === entry) Object.assign(entry, result);
      } catch (error) {
        if (entries.get(cacheKey) !== entry) return;
        entry.error = {
          kind: error instanceof PortalError ? error.kind : error?.code === "INVALID_PERIOD" ? "invalid_filters" : "portal_error",
          status: error?.status ?? null,
          code: error?.code ?? null,
          userMessage: isAccessError(error) ? null : error?.userMessage ?? null,
          scope: error?.scope ?? null,
        };
        entry.errorAt = now().getTime();
        if (!temporaryFailure(entry.error)) {
          entry.data = null;
          entry.at = 0;
          entry.totalDeals = null;
          entry.truncated = false;
        }
        if (isAccessError(entry.error)) purgeVisitor(entry.key, entry);
        logger.warn?.(`[analytics] build failed: ${entry.error.kind} (HTTP ${errorStatus(entry.error)})`);
      } finally {
        entry.building = false;
      }
    })();
  }

  function responseFor(entry) {
    const done = entry.promise || Promise.resolve();
    if (entry.building) {
      return {
        status: 202,
        body: { kind: "loading", error: "Загружаю данные из Битрикс24…", meta: { building: true } },
        done,
      };
    }
    if (entry.error && (!entry.data || !temporaryFailure(entry.error))) {
      return {
        status: errorStatus(entry.error),
        body: {
          error: failureText(entry.error),
          kind: entry.error.kind,
          code: entry.error.code,
          meta: null,
        },
        done,
      };
    }
    const meta = {
      updatedAt: entry.at ? new Date(entry.at).toISOString() : null,
      ageMs: entry.at ? now().getTime() - entry.at : null,
      building: entry.building,
      warning: entry.error ? failureText(entry.error) : null,
      truncated: Boolean(entry.truncated),
      pages: null,
      totalDeals: entry.totalDeals ?? null,
    };

    return { status: 200, body: { ...entry.data, meta }, done };
  }

  function evictEntries() {
    if (entries.size <= 40) return;
    const candidates = [...entries.entries()]
      .filter(([, entry]) => !entry.building)
      .sort((left, right) => (left[1].at || 0) - (right[1].at || 0));
    for (const [key] of candidates) {
      if (entries.size <= 40) break;
      entries.delete(key);
    }
  }

  function getAnalytics({ filters: rawFilters, visitor = {}, force = false } = {}) {
    if (typeof visitor?.authorization !== "string" || !visitor.authorization.trim()) {
      return {
        status: HTTP_BY_KIND.auth_required,
        body: {
          error: failureText({ kind: "auth_required" }),
          kind: "auth_required",
          code: "AUTH_REQUIRED",
          meta: null,
        },
        done: Promise.resolve(null),
      };
    }

    if (!keyPresent) {
      return {
        status: HTTP_BY_KIND.no_key,
        body: { error: failureText({ kind: "no_key" }), kind: "no_key", code: null, meta: null },
        done: Promise.resolve(null),
      };
    }

    let filters;
    try {
      filters = normalizeFilters(rawFilters);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Некорректные параметры фильтра.";
      return {
        status: 400,
        body: { error: message, kind: "invalid_filters", code: error?.code ?? null, meta: null },
        done: Promise.resolve(null),
      };
    }

    const key = hashToken(visitor.authorization);
    const cacheKey = `${key}|${filterSignature(filters)}`;
    let entry = entries.get(cacheKey);
    if (!entry) {
      entry = {
        key,
        data: null,
        at: 0,
        error: null,
        errorAt: null,
        building: false,
        promise: null,
        truncated: false,
        totalDeals: null,
      };
      entries.set(cacheKey, entry);
    }

    const age = entry.at ? now().getTime() - entry.at : Number.POSITIVE_INFINITY;
    const needBuild = force || !entry.data || age >= analyticsTtlMs;
    const errorCooldown = entry.errorAt ? now().getTime() - entry.errorAt < ERROR_RETRY_MS : false;

    if (needBuild && !entry.building && (force || !errorCooldown)) {
      startBuild(entry, { visitor, filters, cacheKey });
      evictEntries();
    }

    return responseFor(entry);
  }

  function getMeta() {
    return {
      keyPresent,
      portalDomain: portalDomain || null,
      defaultPeriod: "30d",
      recentLimits: LIMITS,
      serverTime: now().toISOString(),
      timeZone: "Europe/Moscow",
      app: { name: "Аналитика сделок CRM", version: "1.0.0" },
    };
  }

  function getHealth() {
    return {
      ok: true,
      keyPresent,
      portalDomain: portalDomain || null,
      time: now().toISOString(),
      caches: { analytics: entries.size },
    };
  }

  return {
    getAnalytics,
    getMeta,
    getHealth,
    clearCaches() {
      entries.clear();
      visitorCaches.clear();
    },
  };
}
