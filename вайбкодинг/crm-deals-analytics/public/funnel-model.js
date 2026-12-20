const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

export function portalStageColor(stage, fallback) {
  const raw = String(stage?.color || "").trim();
  return HEX_COLOR.test(raw) ? raw : fallback;
}

export function defaultCollapsed(categoryFilter, groupCount) {
  return String(categoryFilter) === "all" && groupCount > 1;
}

export function aggregateSums(stages) {
  const totals = new Map();
  for (const stage of Array.isArray(stages) ? stages : []) {
    for (const row of Array.isArray(stage?.sums) ? stage.sums : []) {
      const currency = String(row?.currency || "—");
      const amount = Number(row?.amount);
      if (!Number.isFinite(amount)) continue;
      totals.set(currency, (totals.get(currency) || 0) + amount);
    }
  }
  return [...totals.entries()]
    .map(([currency, amount]) => ({ currency, amount }))
    .sort((left, right) => right.amount - left.amount || left.currency.localeCompare(right.currency, "ru"));
}

export function buildFunnelGroups(stages) {
  const list = Array.isArray(stages) ? stages : [];
  const totalCount = list.reduce((sum, stage) => sum + (Number(stage?.count) || 0), 0);
  const groups = new Map();

  for (const stage of list) {
    const categoryId = stage?.categoryId;
    if (!groups.has(categoryId)) {
      groups.set(categoryId, {
        categoryId,
        categoryName: String(stage?.categoryName || `Воронка ${categoryId}`),
        stages: [],
      });
    }
    groups.get(categoryId).stages.push(stage);
  }

  return [...groups.values()].map((group) => {
    const count = group.stages.reduce((sum, stage) => sum + (Number(stage?.count) || 0), 0);
    return {
      ...group,
      count,
      sums: aggregateSums(group.stages),
      share: totalCount > 0 ? (count / totalCount) * 100 : 0,
    };
  });
}
