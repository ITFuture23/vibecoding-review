const RECENT_SELECT = [
  "id",
  "title",
  "amount",
  "currency",
  "stageId",
  "stageSemanticId",
  "categoryId",
  "assignedById",
  "createdAt",
];

const CRM_PATH_PREFIXES = ["/deals", "/categories", "/statuses", "/deal-categories"];

function isCrmPath(pathname) {
  return CRM_PATH_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

function normalizeDeal(row) {
  if (!row || typeof row !== "object") return row;
  return {
    ...row,
    amount: row.amount !== undefined ? row.amount : row.opportunity,
    currency: row.currency !== undefined ? row.currency : row.currencyId,
  };
}

const KIND_BY_CODE = new Map([
  ["MISSING_API_KEY", "no_key"],
  ["TOKEN_MISSING", "no_portal_access"],
  ["SCOPE_DENIED", "scope_denied"],
  ["WRITE_BLOCKED_READONLY_KEY", "read_only_key"],
  ["BITRIX_ACCESS_DENIED", "access_denied"],
  ["B24_TARIFF_RESTRICTION", "tariff"],
  ["TIMEOUT", "timeout"],
  ["UNREACHABLE", "unreachable"],
  ["AGGREGATION_LIMIT_EXCEEDED", "aggregation_limit"],
]);

const SESSION_CODES = new Set([
  "SESSION_EXPIRED",
  "SESSION_INVALID",
  "INVALID_SESSION",
  "VIBE_SESSION_EXPIRED",
  "TOKEN_EXPIRED",
]);

export const HTTP_BY_KIND = {
  no_key: 503,
  auth_required: 401,
  per_user_unavailable: 503,
  session_expired: 401,
  timeout: 504,
  unreachable: 504,
  rate_limited: 429,
  portal_error: 502,
  denied: 403,
  no_portal_access: 403,
  scope_denied: 403,
  read_only_key: 403,
  access_denied: 403,
  tariff: 403,
  forbidden: 403,
  aggregation_limit: 422,
  invalid_filters: 400,
  loading: 202,
};

export const TEXT_BY_KIND = {
  no_key: "Приложение запущено без ключа приложения — данные портала недоступны.",
  per_user_unavailable:
    "Приложению пока не настроен доступ от имени сотрудника. Сообщите администратору приложения.",
  session_expired: "Сессия Битрикс24 истекла. Откройте приложение из меню Битрикс24 ещё раз.",
  timeout: "Портал отвечает дольше обычного, данные ещё не обновились. Он под нагрузкой — попробуйте через несколько минут.",
  unreachable: "Не удалось связаться с порталом. Похоже на временный сбой сети.",
  rate_limited: "Слишком много запросов к порталу. Данные обновятся через несколько минут.",
  denied: "Ключ приложения больше не действует: он отозван, истёк или недействителен.",
  no_portal_access:
    "У ключа приложения нет действующего подключения к порталу Битрикс24. Причина видна на странице ключа в кабинете VibeCode; иногда доступ должен выдать администратор портала.",
  scope_denied: "Приложению не хватает права на доступ к этим данным портала.",
  read_only_key: "Ключ приложения открыт только на чтение, поэтому запись не выполнена.",
  access_denied: "Битрикс24 отказал в доступе: у сотрудника, от имени которого работает приложение, нет прав на эти данные.",
  tariff: "Тариф портала Битрикс24 не включает эту возможность.",
  forbidden: "Платформа VibeCode отказала в доступе к данным портала.",
  auth_required: "Войдите в Битрикс24, чтобы открыть аналитику.",
  aggregation_limit:
    "Слишком большой объём сделок для расчёта: портал не смог агрегировать выборку. Сузьте период или воронку.",
  portal_error: "Портал вернул ошибку при запросе данных.",
};

export class PortalError extends Error {
  constructor(kind, message, status = null, extra = {}) {
    super(message);
    this.name = "PortalError";
    this.kind = kind;
    this.status = status;
    this.code = extra.code ?? null;
    this.scope = extra.scope ?? null;
    this.userMessage = extra.userMessage ?? null;
    this.switchUrl = extra.switchUrl ?? null;
  }
}

function missingScope(message, details) {
  if (typeof details?.requiredScope === "string") return details.requiredScope;
  const match =
    /(?:'|")([\w:-]+(?:\.[\w:-]+)*)(?:'|")/.exec(String(message || "")) ||
    /\b(vibe:[\w-]+(?:\.[\w-]+)*)/.exec(String(message || "")) ||
    /scope:\s*([\w:-]+(?:\.[\w:-]+)*)/i.exec(String(message || ""));
  return match ? match[1] : null;
}

function cabinetLink(switchUrl, baseUrl) {
  if (typeof switchUrl !== "string" || !switchUrl) return null;
  try {
    const origin = new URL(baseUrl).origin;
    const url = new URL(switchUrl, origin);
    return url.origin === origin ? url.href : null;
  } catch {
    return null;
  }
}

export function toPortalError(status, data, options = {}) {
  const nested = data?.error && typeof data.error === "object" ? data.error : {};
  const code = nested.code ?? data?.code ?? null;
  const message =
    nested.message ??
    (typeof data?.error === "string" ? data.error : null) ??
    `portal_error_${status}`;
  const details = nested.details ?? data?.details ?? {};
  const userMessage = [nested.userMessage, data?.userMessage].find(
    (value) => typeof value === "string" && value.trim(),
  ) ?? null;

  let kind;
  if (status === 429) {
    kind = "rate_limited";
  } else if (options.hasAuthorization && status === 401 && SESSION_CODES.has(code)) {
    kind = "session_expired";
  } else if (KIND_BY_CODE.has(code)) {
    kind = KIND_BY_CODE.get(code);
  } else if (status === 401) {
    kind = "denied";
  } else if (status === 403) {
    kind = "forbidden";
  } else {
    kind = "portal_error";
  }

  return new PortalError(kind, message, status, {
    code,
    userMessage,
    scope: kind === "scope_denied" ? missingScope(message, details) : null,
    switchUrl: kind === "read_only_key" ? cabinetLink(details.switchUrl, options.baseUrl) : null,
  });
}

export function failureText(error) {
  if (!error) return TEXT_BY_KIND.portal_error;
  if (error.userMessage) return error.userMessage;
  if (error.kind === "scope_denied" && error.scope) {
    return `Приложению не хватает права «${error.scope}» на доступ к данным портала.`;
  }
  if (error.kind === "read_only_key" && error.switchUrl) {
    return `${TEXT_BY_KIND.read_only_key} Страница ключа: ${error.switchUrl}`;
  }
  return TEXT_BY_KIND[error.kind] || TEXT_BY_KIND.portal_error;
}

function retryAfterMs(response) {
  const value = response.headers.get("retry-after");
  if (!value) return 1000;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, Math.min(60_000, seconds * 1000));
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, Math.min(60_000, date - Date.now()));
  return 1000;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createPortalClient({
  baseUrl,
  apiKey,
  authorization,
  timeoutMs = 180_000,
  logger = console,
  fetchImpl = globalThis.fetch,
  sleepImpl = sleep,
  crmApiVersion = "v2",
} = {}) {
  const base = String(baseUrl || "").replace(/\/+$/, "");
  const key = String(apiKey || "");
  const bearer = typeof authorization === "string" && authorization.trim() ? authorization.trim() : "";

  async function request(pathname, { method = "GET", body, params, retry } = {}) {
    if (!key || !base) {
      throw new PortalError("no_key", "portal key or base URL is absent");
    }

    const url = new URL(`${base}${pathname.startsWith("/") ? pathname : `/${pathname}`}`);
    if (params && typeof params === "object") {
      for (const [name, value] of Object.entries(params)) {
        if (value === undefined || value === null || value === "") continue;
        url.searchParams.set(name, String(value));
      }
    }

    const readOnly =
      method === "GET" ||
      (method === "POST" && (pathname.endsWith("/search") || pathname.endsWith("/aggregate")));
    const mayRetry = retry !== false && readOnly;
    let attempts = mayRetry ? 2 : 1;
    let forceCrmV2 = isCrmPath(pathname);
    let usedCrmFallback = false;
    let lastNetworkError = null;

    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const startedAt = Date.now();
      let response;
      let text;
      try {
        response = await fetchImpl(url.href, {
          method,
          headers: {
            "X-Api-Key": key,
            Accept: "application/json",
            ...(bearer ? { Authorization: bearer } : {}),
            ...(forceCrmV2 ? { "X-Crm-Api": crmApiVersion } : {}),
            ...(body ? { "Content-Type": "application/json" } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
          signal: controller.signal,
          redirect: "error",
        });
        text = await response.text();
      } catch (error) {
        // A broken error body must not turn a known refusal into a retryable timeout.
        if (response?.status === 401 || response?.status === 403) {
          throw toPortalError(response.status, null);
        }
        lastNetworkError =
          error?.name === "AbortError"
            ? new PortalError("timeout", `${pathname} timed out after ${Date.now() - startedAt}ms`)
            : new PortalError("unreachable", `${pathname} failed: ${error?.message || "network error"}`);
        if (attempt + 1 < attempts && lastNetworkError.kind !== "timeout") {
          await sleepImpl(500);
          continue;
        }
        throw lastNetworkError;
      } finally {
        clearTimeout(timer);
      }

      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }

      if (!response.ok) {
        const portalError = toPortalError(response.status, data, {
          hasAuthorization: Boolean(bearer),
          baseUrl: base,
        });
        if (response.status === 422 && !usedCrmFallback && readOnly && portalError.code === "CRM_V3_UNSUPPORTED") {
          usedCrmFallback = true;
          forceCrmV2 = true;
          attempts = Math.max(attempts, attempt + 2);
          continue;
        }
        if (attempt + 1 < attempts && (response.status === 429 || response.status >= 500)) {
          await sleepImpl(response.status === 429 ? retryAfterMs(response) : 1000);
          continue;
        }
        throw portalError;
      }

      if (process.env.DEBUG === "true") {
        const route = pathname.replace(/\/\d+$/, "/:id");
        logger.debug?.(`[portal] ${method} ${route} -> ${response.status} in ${Date.now() - startedAt}ms`);
      }
      const payload = data && typeof data === "object" && "data" in data ? data.data : data;
      const meta = data && typeof data === "object" && data.meta ? data.meta : null;
      return { data: payload, meta };
    }

    throw lastNetworkError || new PortalError("portal_error", "portal request failed");
  }

  // Aggregated report data: the portal counts and sums the filtered deals itself,
  // so the app never pulls the whole selection and never paginates past the offset limit.
  async function aggregateDeals(filter, { groupBy, aggregate } = {}) {
    const body = {
      filter: filter || {},
      aggregate:
        Array.isArray(aggregate) && aggregate.length > 0
          ? aggregate
          : [
              { field: "*", function: "count" },
              { field: "amount", function: "sum" },
            ],
    };
    if (groupBy !== undefined && groupBy !== null) body.groupBy = groupBy;

    const { data, meta } = await request("/deals/aggregate", { method: "POST", body });
    if (!Array.isArray(data?.groups)) {
      throw new PortalError("portal_error", "missing aggregate groups");
    }
    const rows = data.groups;
    const aggregateMeta = data?.meta && typeof data.meta === "object" ? data.meta : meta || {};
    return {
      groups: rows,
      count: Number(data?.count) || 0,
      truncated: Boolean(data.truncated || aggregateMeta.truncated || aggregateMeta.groupsTruncated),
      meta: aggregateMeta,
    };
  }

  // The recent-deals table only needs one bounded page with the fields it shows.
  async function fetchRecentDeals(filter, { limit = 20, select = RECENT_SELECT } = {}) {
    const size = Number(limit);
    const body = {
      filter: filter || {},
      sort: { createdAt: "desc" },
      limit: Number.isFinite(size) && size > 0 ? Math.min(50, Math.floor(size)) : 20,
    };
    if (Array.isArray(select) && select.length > 0) body.select = select;

    const { data } = await request("/deals/search", { method: "POST", body });
    if (!Array.isArray(data)) throw new PortalError("portal_error", "missing recent deals");
    return data.slice(0, body.limit).map(normalizeDeal);
  }

  async function fetchStages(categoryId) {
    const id = Number(categoryId) || 0;
    const entityId = id === 0 ? "DEAL_STAGE" : `DEAL_STAGE_${id}`;
    const stages = [];
    let offset = 0;

    while (true) {
      const { data, meta } = await request("/statuses/search", {
        method: "POST",
        body: {
          filter: { entityId },
          sort: { sort: "asc" },
          limit: 200,
          offset,
        },
      });
      const rows = Array.isArray(data) ? data : [];
      stages.push(...rows);
      if (rows.length === 0 || meta?.hasMore === false) break;
      if (meta?.hasMore === undefined && rows.length < 200) break;
      offset += rows.length;
      if (offset > 5000) break;
    }

    return stages;
  }

  async function fetchCategories() {
    try {
      const { data } = await request("/categories/2", { params: { limit: 100 } });
      if (Array.isArray(data)) return data;
    } catch (error) {
      if (!(error instanceof PortalError) || error.status !== 404) {
        throw error;
      }
    }

    const { data } = await request("/deal-categories", { params: { limit: 100 } });
    const list = Array.isArray(data) ? data : [];
    if (!list.some((category) => Number(category.id) === 0)) {
      list.unshift({ id: 0, name: "Основная воронка", sort: 0, isDefault: true });
    }
    return list;
  }

  async function fetchUsers() {
    const users = [];
    let offset = 0;

    while (true) {
      const { data, meta } = await request("/users", {
        params: { limit: 50, offset },
      });
      const rows = Array.isArray(data) ? data : [];
      users.push(...rows);
      if (rows.length === 0 || meta?.hasMore === false) break;
      if (meta?.hasMore === undefined && rows.length < 50) break;
      offset += rows.length;
      if (offset > 5000) break;
    }

    return users;
  }

  async function fetchUser(userId) {
    if (!/^\d+$/.test(String(userId))) {
      throw new PortalError("portal_error", "invalid user id");
    }
    const { data } = await request(`/users/${userId}`);
    return data;
  }

  async function fetchMe() {
    const { data } = await request("/me");
    return data;
  }

  async function fetchUsersMe() {
    const { data } = await request("/users/me");
    return data;
  }

  return {
    request,
    aggregateDeals,
    fetchRecentDeals,
    fetchStages,
    fetchCategories,
    fetchUsers,
    fetchUser,
    fetchMe,
    fetchUsersMe,
    hasKey: Boolean(key),
    hasAuthorization: Boolean(bearer),
  };
}
