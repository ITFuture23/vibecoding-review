const DEFAULT_CATEGORY_NAME = "Основная воронка";
const UNKNOWN_USER = "Пользователь не найден";
const NO_ASSIGNEE = "Не назначен";
const NO_CURRENCY = "—";

function round(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function money(value) {
  const number = Number(value);
  return Number.isFinite(number) ? round(number, 2) : 0;
}

function currencyOf(row) {
  const currency = typeof row?.currency === "string" ? row.currency.trim() : "";
  return currency || NO_CURRENCY;
}

function semanticsOfStatus(status) {
  const raw = status?.semantics;
  if (raw === "S" || raw === "F" || raw === "P") return raw;
  const extra = status?.extra?.SEMANTICS;
  if (extra === "success") return "S";
  if (extra === "failure" || extra === "apology") return "F";
  if (extra === "process") return "P";
  return null;
}

function categoryList(categories) {
  const list = Array.isArray(categories) ? categories : [];
  const byId = new Map();
  for (const category of list) {
    const id = Number(category?.id);
    if (!Number.isFinite(id)) continue;
    byId.set(id, {
      id,
      name: String(category.name || "").trim() || (id === 0 ? DEFAULT_CATEGORY_NAME : `Воронка ${id}`),
      sort: Number.isFinite(Number(category.sort)) ? Number(category.sort) : id,
      isDefault: Boolean(category.isDefault),
    });
  }
  if (!byId.has(0)) {
    byId.set(0, { id: 0, name: DEFAULT_CATEGORY_NAME, sort: 0, isDefault: true });
  }
  return [...byId.values()].sort((left, right) => left.sort - right.sort || left.id - right.id);
}

function statusesFor(statusesByCategory, categoryId) {
  if (statusesByCategory instanceof Map) {
    return statusesByCategory.get(categoryId) || statusesByCategory.get(String(categoryId)) || [];
  }
  if (!statusesByCategory || typeof statusesByCategory !== "object") return [];
  return statusesByCategory[categoryId] || statusesByCategory[String(categoryId)] || [];
}

export function stageKey(categoryId, stageId) {
  const category = Number(categoryId);
  return `${Number.isFinite(category) ? category : 0}|${String(stageId ?? "")}`;
}

export function buildStageCatalog(categories, statusesByCategory) {
  const result = [];
  const seen = new Set();

  for (const category of categoryList(categories)) {
    const statuses = [...statusesFor(statusesByCategory, category.id)]
      .filter((status) => status && status.statusId !== undefined && status.statusId !== null)
      .sort((left, right) => {
        const sortDiff = Number(left.sort ?? 0) - Number(right.sort ?? 0);
        return sortDiff || String(left.statusId).localeCompare(String(right.statusId), "ru");
      });

    for (const status of statuses) {
      const stageId = String(status.statusId);
      const key = stageKey(category.id, stageId);
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({
        key,
        categoryId: category.id,
        categoryName: category.name,
        categorySort: category.sort,
        stageId,
        name: String(status.name || "").trim() || stageId,
        sort: Number.isFinite(Number(status.sort)) ? Number(status.sort) : 0,
        semantics: semanticsOfStatus(status),
        color: typeof status.color === "string" && status.color.trim() ? status.color.trim() : "#2fc6f6",
      });
    }
  }

  return result.sort(
    (left, right) =>
      left.categorySort - right.categorySort ||
      left.categoryId - right.categoryId ||
      left.sort - right.sort ||
      left.name.localeCompare(right.name, "ru"),
  );
}

function findStage(stageIndex, row) {
  const categoryId = Number.isFinite(Number(row?.categoryId)) ? Number(row.categoryId) : 0;
  const stageId = String(row?.stageId ?? "");
  const direct = stageIndex.get(stageKey(categoryId, stageId));
  if (direct) return direct;

  const prefix = `C${categoryId}:`;
  if (stageId.startsWith(prefix)) {
    const stripped = stageIndex.get(stageKey(categoryId, stageId.slice(prefix.length)));
    if (stripped) return stripped;
  }
  return null;
}

function addToCurrencyMap(map, currency, amount) {
  map.set(currency, round((map.get(currency) || 0) + amount, 2));
}

function currencyArray(map) {
  return [...map.entries()]
    .map(([currency, amount]) => ({ currency, amount: round(amount, 2) }))
    .sort((left, right) => left.currency.localeCompare(right.currency, "ru"));
}

function groupAmount(group) {
  const raw = group?.aggregates?.amount?.sum;
  const number = Number(raw);
  return Number.isFinite(number) ? number : 0;
}

function userFrom(usersById, userId) {
  if (!userId) return NO_ASSIGNEE;
  let user = null;
  if (usersById instanceof Map) {
    user = usersById.get(userId) || usersById.get(String(userId)) || null;
  } else if (usersById && typeof usersById === "object") {
    user = usersById[userId] || usersById[String(userId)] || null;
  }
  if (!user) return UNKNOWN_USER;
  const fullName = [user.name, user.lastName].filter(Boolean).join(" ").trim();
  return fullName || String(user.fullName || "").trim() || UNKNOWN_USER;
}

// Rows come from POST /deals/aggregate grouped by categoryId, stageId,
// stageSemanticId and currency; recentDeals come from a bounded /deals/search.
export function aggregateDeals({
  groups,
  stages,
  categories,
  period,
  recentDeals = [],
  usersById = new Map(),
}) {
  const groupList = Array.isArray(groups) ? groups : [];
  const stageList = Array.isArray(stages) ? stages : [];
  const stageIndex = new Map();
  const buckets = new Map();
  const unknownStages = new Map();

  for (const stage of stageList) {
    const bucket = {
      ...stage,
      count: 0,
      sums: new Map(),
      synthetic: false,
    };
    buckets.set(stage.key, bucket);
    stageIndex.set(stage.key, bucket);
  }

  const openSums = new Map();
  const wonSums = new Map();
  const wonCounts = new Map();
  const currencies = new Set();
  let openCount = 0;
  let wonCount = 0;
  let lostCount = 0;
  let totalCount = 0;

  for (const group of groupList) {
    const categoryId = Number.isFinite(Number(group?.categoryId)) ? Number(group.categoryId) : 0;
    const stageId = String(group?.stageId ?? "");
    const rowSemantics = ["S", "F", "P"].includes(group?.stageSemanticId) ? group.stageSemanticId : null;
    let stage = findStage(stageIndex, { categoryId, stageId });

    if (!stage) {
      const key = stageKey(categoryId, stageId);
      stage = buckets.get(key);
      if (!stage) {
        const categoryName =
          categoryList(categories).find((category) => category.id === categoryId)?.name || `Воронка ${categoryId}`;
        stage = {
          key,
          categoryId,
          categoryName,
          categorySort: 999_999,
          stageId,
          name: stageId ? `Стадия ${stageId}` : "Без стадии",
          sort: 999_999,
          semantics: rowSemantics,
          color: "#94a3b8",
          count: 0,
          sums: new Map(),
          synthetic: true,
        };
        buckets.set(key, stage);
        unknownStages.set(key, { stageId, categoryId, categoryName });
      }
    }
    if (!stage.semantics && rowSemantics) stage.semantics = rowSemantics;

    const count = Math.max(0, Number(group?.count) || 0);
    const amount = money(groupAmount(group));
    const currency = currencyOf(group);
    currencies.add(currency);
    stage.count += count;
    addToCurrencyMap(stage.sums, currency, amount);

    const semantics = stage.semantics || rowSemantics;
    totalCount += count;
    if (semantics === "S") {
      wonCount += count;
      addToCurrencyMap(wonSums, currency, amount);
      wonCounts.set(currency, (wonCounts.get(currency) || 0) + count);
    } else if (semantics === "F") {
      lostCount += count;
    } else {
      openCount += count;
      addToCurrencyMap(openSums, currency, amount);
    }
  }

  const stageRows = [...buckets.values()]
    .sort(
      (left, right) =>
        left.categorySort - right.categorySort ||
        left.categoryId - right.categoryId ||
        left.sort - right.sort ||
        left.name.localeCompare(right.name, "ru"),
    )
    .map((stage) => ({
      key: stage.key,
      categoryId: stage.categoryId,
      categoryName: stage.categoryName,
      stageId: stage.stageId,
      name: stage.name,
      color: stage.color,
      semantics: stage.semantics,
      count: stage.count,
      sums: currencyArray(stage.sums),
      share: totalCount ? round((stage.count / totalCount) * 100, 1) : 0,
      synthetic: Boolean(stage.synthetic),
    }));

  const average = [];
  for (const { currency, amount } of currencyArray(wonSums)) {
    const count = wonCounts.get(currency) || 0;
    if (count > 0) average.push({ currency, amount: round(amount / count, 2), count });
  }

  const recentRows = [...(Array.isArray(recentDeals) ? recentDeals : [])]
    .sort((left, right) => String(right?.createdAt || "").localeCompare(String(left?.createdAt || "")))
    .map((deal) => {
      const stage = findStage(stageIndex, deal);
      const assignedId = Number(deal?.assignedById) || 0;
      return {
        id: Number(deal?.id) || 0,
        title: String(deal?.title || "").trim() || `Сделка ${deal?.id ?? ""}`.trim(),
        amount: money(deal?.amount),
        currency: currencyOf(deal),
        stageId: String(deal?.stageId ?? ""),
        stageName: stage?.name || (deal?.stageId ? `Стадия ${deal.stageId}` : "Без стадии"),
        stageColor: stage?.color || "#94a3b8",
        categoryId: Number.isFinite(Number(deal?.categoryId)) ? Number(deal.categoryId) : 0,
        categoryName: stage?.categoryName || "",
        assignedId,
        assignedName: userFrom(usersById, assignedId),
        createdAt: deal?.createdAt || null,
        dealPath: deal?.id ? `/crm/deal/details/${Number(deal.id)}/` : null,
      };
    });

  const stageSeries = stageRows.map((stage) => ({
    key: stage.key,
    label: stage.name,
    categoryName: stage.categoryName,
    count: stage.count,
  }));

  return {
    period,
    kpi: {
      open: { count: openCount, byCurrency: currencyArray(openSums) },
      won: { count: wonCount, byCurrency: currencyArray(wonSums) },
      lost: { count: lostCount },
      avgCheck: { available: wonCount > 0, byCurrency: average },
      total: { count: totalCount },
    },
    stages: stageRows,
    stageSeries,
    recentDeals: recentRows,
    totals: {
      count: totalCount,
      stages: stageRows.length,
      funnels: categoryList(categories).length,
      currencies: [...currencies].sort((left, right) => left.localeCompare(right, "ru")),
    },
    warnings: {
      unknownStages: [...unknownStages.values()],
    },
  };
}
