import { createHash } from "node:crypto";

import { aggregateDeals, buildStageCatalog } from "./analytics.js";
import { HTTP_BY_KIND, PortalError, failureText } from "./portal.js";
import { InvalidPeriodError, isDateString, normalizeTimeZone, resolvePeriod } from "./time.js";

const PRESETS = new Set(["today", "7d", "30d", "month", "prevmonth", "custom"]);
const LIMITS = [10, 15, 20];
const IDENTITY_TTL_MS = 10 * 60_000;
const ERROR_RETRY_MS = 5000;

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
  const maxDeals = Number(config.maxDeals ?? 50_000);

  const entries = new Map();
  const identities = new Map();
  const dictionaries = new Map();
  const usersCache = new Map();

  function visitorKey(visitor) {
    return visitor?.authorization
      ? `token:${hashToken(visitor.authorization)}`
      : `owner:${String(visitor?.userId || "anon")}`;
  }

  function clientFor(visitor) {
    const client = clientFactory(visitor || {});
    if (!client) throw new PortalError("portal_error", "portal client is unavailable");
    return client;
  }

  async function getIdentity(client, visitor) {
    const key = visitorKey(visitor);
    const cached = identities.get(key);
    if (cached && now().getTime() - cached.at < IDENTITY_TTL_MS) return cached.identity;

    let identity;
    if (visitor?.authorization) {
      const me = await client.fetchMe();
      const current = me?.currentUser;
      if (!current) {
        throw new PortalError("session_expired", "visitor session has no current user");
      }
      const rawId = String(current.bitrixUserId ?? "").trim();
      if (!/^\d+$/.test(rawId)) {
        throw new PortalError("session_expired", "visitor session has no numeric Bitrix24 user id");
      }
      let profile = null;
      try {
        profile = await client.fetchUsersMe();
      } catch {
        // The portal session is still valid; the profile only enriches the access label.
      }
      identity = {
        userId: Number(rawId),
        name:
          displayName(profile) ||
          String(current.name || current.fullName || visitor.name || "").trim(),
        avatarUrl: avatarOf(profile) || avatarOf(current),
        timeZone: normalizeTimeZone(profile?.timeZone || current.timeZone || visitor.timeZone || "Europe/Moscow"),
        mode: "visitor",
        isAdmin: adminFlag(profile?.isAdmin, current?.isAdmin, current?.admin),
      };
    } else {
      const me = await client.fetchUsersMe();
      const userId = Number(me?.id);
      if (!Number.isInteger(userId) || userId <= 0) {
        throw new PortalError("portal_error", "portal did not return the current user");
      }
      identity = {
        userId,
        name: displayName(me),
        avatarUrl: avatarOf(me),
        timeZone: normalizeTimeZone(me?.timeZone || "Europe/Moscow"),
        mode: "owner",
        isAdmin: adminFlag(me?.isAdmin, me?.admin),
      };
    }

    identities.set(key, { at: now().getTime(), identity });
    return identity;
  }

  async function getDictionaries(client, cacheKey) {
    const cached = dictionaries.get(cacheKey);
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
          if (categoryId === 0) throw error;
          statusesByCategory[categoryId] = [];
          warnings.push(`Не удалось загрузить стадии воронки «${category.name || categoryId}».`);
        }
      }

      const stages = buildStageCatalog(categories, statusesByCategory);
      if (stages.length === 0) {
        throw new PortalError("portal_error", "portal returned no deal stages");
      }

      const value = { categories, statusesByCategory, stages, warnings };
      dictionaries.set(cacheKey, { at: now().getTime(), value });
      if (dictionaries.size > 40) {
        const oldest = [...dictionaries.entries()]
          .sort((left, right) => left[1].at - right[1].at)
          .slice(0, dictionaries.size - 40);
        for (const [key] of oldest) dictionaries.delete(key);
      }
      return value;
    } catch (error) {
      if (cached) {
        return {
          ...cached.value,
          warnings: [...cached.value.warnings, failureText(error)],
        };
      }
      throw error;
    }
  }

  async function getUsers(client, cacheKey) {
    const cached = usersCache.get(cacheKey);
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
      usersCache.set(cacheKey, { at: now().getTime(), value });
      if (usersCache.size > 40) {
        const oldest = [...usersCache.entries()]
          .sort((left, right) => left[1].at - right[1].at)
          .slice(0, usersCache.size - 40);
        for (const [key] of oldest) usersCache.delete(key);
      }
      return value;
    } catch (error) {
      if (cached) {
        return { ...cached.value, warning: failureText(error) };
      }
      return { map: new Map(), warning: failureText(error) };
    }
  }

  async function resolveUsers(client, ids, cacheKey) {
    const base = await getUsers(client, cacheKey);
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
      } catch {
        // One unavailable profile must not break the dashboard.
      }
    }

    return { map, warning: base.warning };
  }

  async function build(entry, { client, visitor, filters }) {
    const identity = await getIdentity(client, visitor);
    if (!visitor?.authorization && identity.mode === "owner") {
      const rawVisitorId = String(visitor?.userId || "").trim();
      if (rawVisitorId && (!/^\d+$/.test(rawVisitorId) || Number(rawVisitorId) !== identity.userId)) {
        throw new PortalError("owner_only", "owner direct access is restricted to the key owner");
      }
    }
    const period = resolvePeriod(filters, now(), identity.timeZone);
    const dictionary = await getDictionaries(client, visitorKey(visitor));

    const dealFilter = {
      createdAt: { $gte: period.fromIso, $lt: period.toIso },
    };
    if (filters.categoryId !== "all") dealFilter.categoryId = filters.categoryId;
    if (filters.assigned === "me") dealFilter.assignedById = identity.userId;
    else if (typeof filters.assigned === "number") dealFilter.assignedById = filters.assigned;

    const dealsResult = await client.fetchAllDeals(dealFilter, { maxRecords: maxDeals });
    const assignedIds = dealsResult.deals.map((deal) => Number(deal?.assignedById)).filter((id) => id > 0);
    const resolvedUsers = await resolveUsers(client, assignedIds, visitorKey(visitor));

    const analytics = aggregateDeals({
      deals: dealsResult.deals,
      stages: dictionary.stages,
      categories: dictionary.categories,
      period,
      recentLimit: filters.limit,
      usersById: resolvedUsers.map,
    });

    const messages = [...dictionary.warnings];
    if (resolvedUsers.warning) messages.push(resolvedUsers.warning);
    if (dealsResult.truncated) {
      messages.push(
        `Выборка больше ${maxDeals.toLocaleString("ru-RU")} сделок: показаны не все записи. Сузьте период или воронку.`,
      );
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

    entry.data = {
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
        source: identity.mode === "visitor" ? "bitrix24_user_session" : "app_key_owner",
        mode:
          filters.assigned === "me"
            ? "self"
            : typeof filters.assigned === "number"
              ? "employee"
              : identity.mode === "visitor"
                ? "portal_acl"
                : "owner_key",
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
    entry.at = now().getTime();
    entry.error = null;
    entry.errorAt = null;
    entry.truncated = Boolean(dealsResult.truncated);
    entry.pages = dealsResult.pages;
    entry.totalDeals = dealsResult.total;
  }

  function startBuild(entry, context) {
    if (entry.building) return entry.promise;

    entry.building = true;
    entry.promise = (async () => {
      try {
        await build(entry, context);
      } catch (error) {
        entry.error = {
          kind: error instanceof PortalError ? error.kind : error?.code === "INVALID_PERIOD" ? "invalid_filters" : "portal_error",
          message: error?.message || "unknown error",
          code: error?.code ?? null,
          userMessage: error?.userMessage ?? null,
          scope: error?.scope ?? null,
        };
        entry.errorAt = now().getTime();
        logger.warn?.(
          `[analytics] build failed: ${entry.error.kind}${entry.error.code ? ` (${entry.error.code})` : ""} — ${entry.error.message}`,
        );
      } finally {
        entry.building = false;
      }
      return entry;
    })();

    return entry.promise;
  }

  function responseFor(entry) {
    const meta = {
      updatedAt: entry.at ? new Date(entry.at).toISOString() : null,
      ageMs: entry.at ? now().getTime() - entry.at : null,
      building: entry.building,
      warning: entry.error ? failureText(entry.error) : null,
      truncated: Boolean(entry.truncated),
      pages: entry.pages ?? null,
      totalDeals: entry.totalDeals ?? null,
    };

    if (entry.data) {
      return {
        status: 200,
        body: { ...entry.data, meta },
        done: entry.promise || Promise.resolve(entry),
      };
    }

    if (entry.error) {
      return {
        status: HTTP_BY_KIND[entry.error.kind] || 502,
        body: {
          error: failureText(entry.error),
          kind: entry.error.kind,
          code: entry.error.code ?? null,
          meta,
        },
        done: entry.promise || Promise.resolve(entry),
      };
    }

    return {
      status: 202,
      body: {
        error: "Данные ещё загружаются. Портал отвечает медленно, подождите.",
        kind: "loading",
        meta,
      },
      done: entry.promise || Promise.resolve(entry),
    };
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

    const cacheKey = `${portalDomain || "portal"}|${visitorKey(visitor)}|${filterSignature(filters)}`;
    let entry = entries.get(cacheKey);
    if (!entry) {
      entry = {
        data: null,
        at: 0,
        error: null,
        errorAt: null,
        building: false,
        promise: null,
        truncated: false,
        pages: null,
        totalDeals: null,
      };
      entries.set(cacheKey, entry);
      evictEntries();
    }

    const age = entry.at ? now().getTime() - entry.at : Number.POSITIVE_INFINITY;
    const needBuild = force || !entry.data || age >= analyticsTtlMs;
    const errorCooldown = entry.errorAt ? now().getTime() - entry.errorAt < ERROR_RETRY_MS : false;

    if (needBuild && !entry.building && (force || !errorCooldown)) {
      try {
        startBuild(entry, { client: clientFor(visitor), visitor, filters });
      } catch (error) {
        entry.error = {
          kind: error instanceof PortalError ? error.kind : "portal_error",
          message: error?.message || "portal client error",
          code: error?.code ?? null,
          userMessage: error?.userMessage ?? null,
          scope: error?.scope ?? null,
        };
        entry.errorAt = now().getTime();
      }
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
      identities.clear();
      dictionaries.clear();
      usersCache.clear();
    },
  };
}
