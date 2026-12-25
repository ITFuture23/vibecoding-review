import { buildFunnelGroups, defaultCollapsed, portalStageColor } from "./funnel-model.js";
import {
  barConclusion,
  barSeries,
  lineConclusion,
  lineSeries,
  normalizeChartType,
  normalizeFunnelView,
  pieConclusion,
  pieSeries,
} from "./chart-model.js";

const STAGE_PALETTE = ["#d4af37", "#9a7415", "#2a2e35", "#b8962e", "#6b7280", "#e1bf48", "#7b8190", "#111317"];
const PERIOD_PRESETS = new Set(["today", "7d", "30d", "custom"]);
const ACCESS_ERROR_KINDS = new Set([
  "auth_required",
  "session_expired",
  "denied",
  "forbidden",
  "access_denied",
  "scope_denied",
  "no_portal_access",
  "tariff",
  "read_only_key",
]);

const state = {
  meta: null,
  data: null,
  filters: {
    preset: "30d",
    from: null,
    to: null,
    categoryId: "all",
    assigned: "all",
    limit: 20,
  },
  requestId: 0,
  controller: null,
  fetching: false,
  timer: null,
  pollAttempts: 0,
  categoriesSignature: "",
  employeesSignature: "",
  lastStatus: null,
  funnelScope: "",
  collapsedFunnels: new Set(),
  funnelView: "list",
  chartType: "bar",
};

const els = {
  periodPresets: document.querySelector("#period-presets"),
  assignedSelect: document.querySelector("#assigned-select"),
  funnelSelect: document.querySelector("#funnel-select"),
  limitSelect: document.querySelector("#limit-select"),
  dateFrom: document.querySelector("#date-from"),
  dateTo: document.querySelector("#date-to"),
  customDates: document.querySelector("#custom-dates"),
  filterNote: document.querySelector("#filter-note"),
  notice: document.querySelector("#notice"),
  loading: document.querySelector("#loading"),
  loadingCaption: document.querySelector("#loading-caption"),
  errorState: document.querySelector("#error-state"),
  errorTitle: document.querySelector("#error-title"),
  errorMessage: document.querySelector("#error-message"),
  errorHint: document.querySelector("#error-hint"),
  retryButton: document.querySelector("#retry-button"),
  dashboard: document.querySelector("#dashboard"),
  refreshButton: document.querySelector("#refresh-button"),
  portalChip: document.querySelector("#portal-chip"),
  portalName: document.querySelector("#portal-name"),
  portalDot: document.querySelector(".portal-dot"),
  userChip: document.querySelector("#user-chip"),
  userAvatar: document.querySelector("#user-avatar"),
  userInitials: document.querySelector("#user-initials"),
  userName: document.querySelector("#user-name"),
  kpiOpenAmount: document.querySelector("#kpi-open-amount"),
  kpiOpenMeta: document.querySelector("#kpi-open-meta"),
  kpiOpenCurrencies: document.querySelector("#kpi-open-currencies"),
  kpiWonCount: document.querySelector("#kpi-won-count"),
  kpiWonMeta: document.querySelector("#kpi-won-meta"),
  kpiWonCurrencies: document.querySelector("#kpi-won-currencies"),
  kpiAvgAmount: document.querySelector("#kpi-avg-amount"),
  kpiAvgMeta: document.querySelector("#kpi-avg-meta"),
  kpiAvgCurrencies: document.querySelector("#kpi-avg-currencies"),
  funnelChart: document.querySelector("#funnel-chart"),
  funnelEmpty: document.querySelector("#funnel-empty"),
  funnelMeta: document.querySelector("#funnel-meta"),
  funnelViewSwitch: document.querySelector("#funnel-view-switch"),
  funnelListView: document.querySelector("#funnel-list-view"),
  funnelChartsView: document.querySelector("#funnel-charts-view"),
  chartTypeSwitch: document.querySelector("#chart-type-switch"),
  chartStage: document.querySelector("#chart-stage"),
  chartConclusion: document.querySelector("#chart-conclusion"),
  chartConclusionText: document.querySelector("#chart-conclusion-text"),
  dealsBody: document.querySelector("#deals-body"),
  dealsEmpty: document.querySelector("#deals-empty"),
  dealsMeta: document.querySelector("#deals-meta"),
  updatedLabel: document.querySelector("#updated-label"),
  tooltip: document.querySelector("#tooltip"),
};

const numberFormatters = new Map();
const moneyFormatters = new Map();
const dateTimeFormatters = new Map();

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

function toNumber(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function formatNumber(value, digits = 0) {
  const number = toNumber(value);
  const key = String(digits);
  let formatter = numberFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: digits, minimumFractionDigits: 0 });
    numberFormatters.set(key, formatter);
  }
  return formatter.format(number);
}

function formatMoney(value, currency) {
  const amount = toNumber(value);
  if (!currency || currency === "—") return formatNumber(amount, amount % 1 ? 2 : 0);
  const key = String(currency);
  let formatter = moneyFormatters.get(key);
  if (formatter === undefined) {
    try {
      formatter = new Intl.NumberFormat("ru-RU", {
        style: "currency",
        currency: key,
        maximumFractionDigits: key === "RUB" ? 0 : 2,
      });
    } catch {
      formatter = null;
    }
    moneyFormatters.set(key, formatter);
  }
  return formatter ? formatter.format(amount) : `${formatNumber(amount, 2)} ${key}`;
}

function formatPercent(value) {
  return `${formatNumber(toNumber(value), 1)}%`;
}

function formatDateTime(iso, timeZone) {
  if (!iso) return "—";
  const zone = timeZone || "Europe/Moscow";
  let formatter = dateTimeFormatters.get(zone);
  if (!formatter) {
    try {
      formatter = new Intl.DateTimeFormat("ru-RU", {
        timeZone: zone,
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      });
    } catch {
      formatter = new Intl.DateTimeFormat("ru-RU", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      });
    }
    dateTimeFormatters.set(zone, formatter);
  }
  return formatter.format(new Date(iso));
}

function formatTime(iso, timeZone) {
  const full = formatDateTime(iso, timeZone);
  const match = /\s(\d{2}:\d{2})$/.exec(full);
  return match ? match[1] : full;
}

function formatRelative(ageMs) {
  const age = Number(ageMs);
  if (!Number.isFinite(age) || age < 0) return "";
  if (age < 60_000) return "только что";
  if (age < 3_600_000) return `${Math.max(1, Math.floor(age / 60_000))} мин назад`;
  if (age < 86_400_000) return `${Math.max(1, Math.floor(age / 3_600_000))} ч назад`;
  return `${Math.floor(age / 86_400_000)} дн назад`;
}

function plural(count, forms) {
  const value = Math.abs(toNumber(count));
  const mod100 = value % 100;
  const mod10 = value % 10;
  if (mod100 > 10 && mod100 < 20) return forms[2];
  if (mod10 > 1 && mod10 < 5) return forms[1];
  if (mod10 === 1) return forms[0];
  return forms[2];
}

function todayInputValue() {
  const now = new Date();
  const offset = now.getTimezoneOffset();
  return new Date(now.getTime() - offset * 60_000).toISOString().slice(0, 10);
}

function addDaysInput(value, amount) {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

function isDateInput(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function debounce(fn, delay) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

function setBusy(busy) {
  els.refreshButton.disabled = Boolean(busy);
  els.refreshButton.classList.toggle("is-busy", Boolean(busy));
  els.refreshButton.setAttribute("aria-busy", busy ? "true" : "false");
}

function updateFilterNote(text, isError = false) {
  els.filterNote.textContent = text;
  els.filterNote.classList.toggle("is-error", Boolean(isError));
}

function defaultFilterNote() {
  updateFilterNote("Период считается по дате создания сделки в часовом поясе портала.", false);
}

function setActive(container, attribute, value) {
  for (const button of container.querySelectorAll(`button[data-${attribute}]`)) {
    const active = button.dataset[attribute] === value;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
  }
}

function readFilters() {
  const preset = els.periodPresets.querySelector("button.is-active")?.dataset.preset || "30d";
  const assigned = els.assignedSelect.value || "all";
  const filters = {
    preset,
    from: null,
    to: null,
    categoryId: els.funnelSelect.value || "all",
    assigned,
    limit: toNumber(els.limitSelect.value, 20),
  };

  if (preset === "custom") {
    const from = els.dateFrom.value;
    const to = els.dateTo.value;
    if (!isDateInput(from) || !isDateInput(to)) {
      updateFilterNote("Укажите корректные даты начала и окончания периода.", true);
      return null;
    }
    if (from > to) {
      updateFilterNote("Дата начала не может быть позже даты окончания.", true);
      return null;
    }
    filters.from = from;
    filters.to = to;
  }

  return filters;
}

function buildAnalyticsUrl(force) {
  const params = new URLSearchParams({
    preset: state.filters.preset,
    categoryId: String(state.filters.categoryId),
    assigned: state.filters.assigned,
    limit: String(state.filters.limit),
  });
  if (state.filters.preset === "custom") {
    params.set("from", state.filters.from || "");
    params.set("to", state.filters.to || "");
  }
  if (force) params.set("force", "1");
  return `/api/analytics?${params.toString()}`;
}

function showLoadingState(message) {
  els.loading.hidden = false;
  els.errorState.hidden = true;
  els.dashboard.hidden = true;
  els.loadingCaption.textContent = message || "Загружаю данные из Битрикс24…";
  els.loading.setAttribute("aria-busy", "true");
  notifyFrameHeight();
}

function showDashboard() {
  els.loading.hidden = true;
  els.loading.setAttribute("aria-busy", "false");
  els.errorState.hidden = true;
  els.dashboard.hidden = false;
}

function showError(payload) {
  const kind = payload?.kind || "portal_error";
  const copy = {
    no_key: {
      title: "Нет доступа к данным портала",
      hint: "Приложение запущено без ключа доступа. Если оно только что опубликовано, подождите минуту и обновите страницу.",
    },
    session_expired: {
      title: "Сессия Битрикс24 истекла",
      hint: "Откройте приложение из меню Битрикс24 ещё раз, чтобы обновить сессию.",
    },
    auth_required: {
      title: "Нужна авторизация в Битрикс24",
      hint: "Откройте приложение из меню Битрикс24 или обновите страницу — вход выполняется через вашу учётную запись.",
    },
    per_user_unavailable: {
      title: "Доступ от имени сотрудника не настроен",
      hint: "Сообщите администратору приложения: для работы с правами CRM нужен ключ авторизации приложения.",
    },
    aggregation_limit: {
      title: "Слишком много сделок для отчёта",
      hint: "Выберите более короткий период, одну воронку или одного ответственного.",
    },
    scope_denied: {
      title: "Недостаточно прав приложения",
      hint: "Ключу приложения не хватает доступа к CRM. Обратитесь к администратору портала.",
    },
    access_denied: {
      title: "Портал не разрешил доступ",
      hint: "У вашей учётной записи нет прав на эти сделки. Обратитесь к администратору портала.",
    },
    tariff: {
      title: "Тариф портала не включает метод",
      hint: "Обратитесь к администратору портала: текущий тариф не разрешает чтение этих данных.",
    },
    invalid_filters: {
      title: "Проверьте параметры отчёта",
      hint: "Измените период или воронку и попробуйте снова.",
    },
    timeout: {
      title: "Портал отвечает слишком долго",
      hint: "Битрикс24 не успел ответить. Попробуйте повторить через минуту — данные не потеряны.",
    },
    unreachable: {
      title: "Портал временно недоступен",
      hint: "Не удалось связаться с Битрикс24. Повторите попытку через минуту.",
    },
    rate_limited: {
      title: "Слишком много запросов",
      hint: "Портал ограничил частоту обращений. Подождите минуту и повторите.",
    },
  }[kind] || {
    title: kind === "network" ? "Нет связи с приложением" : "Не удалось загрузить данные",
    hint: "Повторите попытку. Если ошибка остаётся, проверьте подключение к порталу.",
  };

  els.loading.hidden = true;
  els.dashboard.hidden = true;
  els.errorState.hidden = false;
  els.errorTitle.textContent = copy.title;
  els.errorMessage.textContent = payload?.error || "Попробуйте обновить отчёт.";
  els.errorHint.textContent = copy.hint;
  els.errorHint.hidden = !copy.hint;
  els.retryButton.textContent = kind === "no_key" ? "Проверить снова" : "Повторить";
  els.portalDot.classList.toggle("is-offline", kind === "timeout" || kind === "unreachable" || kind === "network");
  notifyFrameHeight();
}

function showNotice(text, kind = "warning") {
  if (!text) {
    hideNotice();
    return;
  }
  els.notice.hidden = false;
  els.notice.className = "notice";
  if (kind === "info") els.notice.classList.add("is-info");
  if (kind === "error") els.notice.classList.add("is-error");
  els.notice.textContent = text;
  notifyFrameHeight();
}

function hideNotice() {
  els.notice.hidden = true;
  els.notice.textContent = "";
}

function stopPoll() {
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }
  state.pollAttempts = 0;
}

function schedulePoll() {
  if (state.timer) clearTimeout(state.timer);
  if (state.pollAttempts >= 180) {
    setBusy(false);
    showNotice("Портал отвечает слишком долго. Данные появятся позже — нажмите «Обновить» ещё раз.", "info");
    return;
  }
  const delay = Math.min(1_500 + state.pollAttempts * 400, 5_000);
  state.pollAttempts += 1;
  state.timer = setTimeout(() => {
    state.timer = null;
    loadAnalytics({ polling: true });
  }, delay);
}

async function loadMeta() {
  try {
    const response = await fetch("/api/meta", { cache: "no-store", headers: { Accept: "application/json" } });
    if (!response.ok) return;
    state.meta = await response.json();
    if (!state.data) renderPortalMeta();
  } catch {
    // The dashboard still works from the analytics response.
  }
}

async function loadAnalytics({ force = false, polling = false } = {}) {
  if (polling && state.fetching) return;

  if (!polling) {
    if (state.controller) state.controller.abort();
    state.controller = new AbortController();
    state.requestId += 1;
    stopPoll();
    setBusy(true);
    if (!state.data) showLoadingState();
  }

  const requestId = state.requestId;
  const controller = state.controller || new AbortController();
  state.fetching = true;

  try {
    const response = await fetch(buildAnalyticsUrl(force), {
      signal: controller.signal,
      cache: "no-store",
      headers: { Accept: "application/json" },
    });

    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = {};
    }
    if (requestId !== state.requestId) return;
    state.lastStatus = response.status;

    if (response.status === 202) {
      if (state.data) clearReport({ resetFilters: false });
      showLoadingState(payload?.error);
      setBusy(true);
      schedulePoll();
      return;
    }

    if (!response.ok) {
      handleFailure(payload, response.status);
      return;
    }

    state.data = payload;
    renderAll(payload);
    setBusy(Boolean(payload.meta?.building));
    if (payload.meta?.building) schedulePoll();
    else stopPoll();
  } catch (error) {
    if (error?.name === "AbortError") return;
    if (requestId !== state.requestId) return;
    handleFailure({
      error: "Не удалось связаться с приложением. Проверьте соединение и повторите.",
      kind: "network",
    });
  } finally {
    if (requestId === state.requestId) state.fetching = false;
  }
}

function isAccessFailure(payload, status) {
  if (status === 401 || status === 403) return true;
  return ACCESS_ERROR_KINDS.has(payload?.kind);
}

function clearReport({ resetFilters = true } = {}) {
  state.data = null;
  state.funnelScope = "";
  state.collapsedFunnels = new Set();

  clear(els.dealsBody);
  clear(els.funnelChart);
  clear(els.chartStage);
  clear(els.kpiOpenCurrencies);
  clear(els.kpiWonCurrencies);
  clear(els.kpiAvgCurrencies);
  els.kpiOpenAmount.textContent = "—";
  els.kpiOpenMeta.textContent = "—";
  els.kpiWonCount.textContent = "—";
  els.kpiWonMeta.textContent = "—";
  els.kpiAvgAmount.textContent = "—";
  els.kpiAvgMeta.textContent = "—";
  els.funnelMeta.textContent = "—";
  els.dealsMeta.textContent = "—";
  els.chartConclusion.hidden = true;
  els.chartConclusionText.textContent = "";
  els.updatedLabel.textContent = "Данные ещё не загружены";

  if (resetFilters) {
    state.categoriesSignature = "";
    state.employeesSignature = "";
    state.filters.assigned = "all";
    state.filters.categoryId = "all";
    clear(els.funnelSelect);
    els.funnelSelect.append(new Option("Все воронки", "all"));
    clear(els.assignedSelect);
    els.assignedSelect.append(new Option("Все доступные", "all"));
    els.assignedSelect.append(new Option("Только мои", "me"));
    els.assignedSelect.value = "all";
  }

  els.userChip.hidden = true;
  els.userChip.removeAttribute("title");
  els.userInitials.textContent = "";
  els.userName.textContent = "";
  els.userAvatar.onerror = null;
  els.userAvatar.removeAttribute("src");
  els.userAvatar.hidden = true;
  clear(els.tooltip);
  hideTooltip();
  hideNotice();
}

function handleFailure(payload, status) {
  const message = payload?.error || "Не удалось получить данные из Битрикс24.";
  if (isAccessFailure(payload, status)) {
    clearReport();
    showError(payload || { kind: "portal_error", error: message });
    setBusy(false);
    stopPoll();
    return;
  }
  if (state.data?.meta?.updatedAt && (status >= 500 || payload?.kind === "network")) {
    showNotice(
      `${message} Показаны данные от ${formatTime(state.data.meta.updatedAt, state.data.identity?.timeZone)}.`,
      "error",
    );
    setBusy(false);
    stopPoll();
    els.portalDot.classList.add("is-offline");
    return;
  }
  clearReport({ resetFilters: false });
  showError(payload || { kind: "portal_error", error: message });
  setBusy(false);
  stopPoll();
}

function stageColor(seed, index = 0) {
  const key = String(seed ?? index);
  let hash = 0;
  for (let position = 0; position < key.length; position += 1) {
    hash = (hash * 31 + key.charCodeAt(position)) | 0;
  }
  return STAGE_PALETTE[Math.abs(hash) % STAGE_PALETTE.length];
}

function addChip(container, text) {
  container.append(make("span", "currency-chip", text));
}

function currencyLabel(currency) {
  return currency && currency !== "—" ? currency : "без валюты";
}

function formatSums(sums) {
  if (!Array.isArray(sums) || sums.length === 0) return "0";
  return sums.map((row) => formatMoney(row.amount, row.currency)).join(" · ");
}

function renderBigAmount(container, rows, emptyText = "—", { showSymbol = true } = {}) {
  clear(container);
  if (!Array.isArray(rows) || rows.length === 0) {
    container.textContent = emptyText;
    return;
  }
  if (rows.length === 1) {
    container.textContent = showSymbol
      ? formatMoney(rows[0].amount, rows[0].currency)
      : formatNumber(rows[0].amount, toNumber(rows[0].amount) % 1 ? 2 : 0);
    return;
  }
  for (const row of rows.slice(0, 3)) {
    const line = make("span", "currency-row");
    line.append(make("span", "", formatNumber(row.amount, toNumber(row.amount) % 1 ? 2 : 0)));
    line.append(make("span", "currency-code", currencyLabel(row.currency)));
    container.append(line);
  }
  if (rows.length > 3) {
    container.append(make("span", "currency-code", `+${rows.length - 3}`));
  }
}

function portalDomain() {
  return String(state.data?.portal?.domain || state.meta?.portalDomain || "").trim();
}

function portalImageUrl(raw) {
  const value = String(raw || "").trim();
  if (!value) return null;
  if (/^https:\/\//i.test(value)) return value;
  if (/^http:\/\//i.test(value)) return `https://${value.slice(7)}`;
  if (/^\/\//.test(value)) return `https:${value}`;
  const domain = portalDomain();
  if (!domain) return null;
  if (value.startsWith("/")) return `https://${domain}${value}`;
  return null;
}

function initialsOf(name) {
  return String(name || "")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("");
}

function renderUser(data) {
  const identity = data?.identity || {};
  const name = String(identity.name || "").trim();
  const avatar = portalImageUrl(identity.avatarUrl);
  if (!name && !avatar) {
    els.userChip.hidden = true;
    return;
  }
  els.userChip.hidden = false;
  els.userName.textContent = name || "Пользователь";
  els.userChip.title = name ? `${name} · Битрикс24` : "Пользователь Битрикс24";
  els.userInitials.textContent = initialsOf(name);
  if (avatar) {
    els.userAvatar.src = avatar;
    els.userAvatar.hidden = false;
    els.userInitials.hidden = true;
    els.userAvatar.onerror = () => {
      els.userAvatar.hidden = true;
      els.userInitials.hidden = false;
    };
  } else {
    els.userAvatar.hidden = true;
    els.userInitials.hidden = false;
  }
}

function renderPortalMeta() {
  const domain = portalDomain();
  els.portalName.textContent = domain || "Портал Битрикс24";
  els.portalChip.title = domain ? `Подключённый портал: ${domain}` : "Подключённый портал";
  document.title = domain ? `Аналитика сделок — ${domain}` : "Аналитика сделок CRM";
}

function visibleStages(data) {
  const stages = Array.isArray(data?.stages) ? data.stages : [];
  const categoryId = data?.filters?.categoryId ?? state.filters.categoryId;
  if (categoryId === "all" || categoryId === undefined || categoryId === null) return stages;
  return stages.filter((stage) => String(stage.categoryId) === String(categoryId));
}

function renderChrome(data) {
  renderPortalMeta();
  renderUser(data);

  const stages = visibleStages(data);
  const funnels = new Set(stages.map((stage) => stage.categoryId)).size;
  const total = toNumber(data?.kpi?.total?.count);
  els.funnelMeta.textContent = `${formatNumber(funnels)} ${plural(funnels, [
    "воронка",
    "воронки",
    "воронок",
  ])} · ${formatNumber(stages.length)} ${plural(stages.length, ["стадия", "стадии", "стадий"])} · ${formatNumber(
    total,
  )} ${plural(total, ["сделка", "сделки", "сделок"])}`;
}

function renderCategories(data) {
  const categories = Array.isArray(data?.categories) ? data.categories : [];
  const signature = JSON.stringify(categories.map((category) => [category.id, category.name]));
  if (signature === state.categoriesSignature) return;
  state.categoriesSignature = signature;

  const desired = String(state.filters.categoryId);
  clear(els.funnelSelect);
  els.funnelSelect.append(new Option("Все воронки", "all"));
  for (const category of categories) {
    els.funnelSelect.append(new Option(String(category.name || `Воронка ${category.id}`), String(category.id)));
  }

  if ([...els.funnelSelect.options].some((option) => option.value === desired)) {
    els.funnelSelect.value = desired;
  } else {
    state.filters.categoryId = "all";
    els.funnelSelect.value = "all";
  }
}

function renderEmployees(data) {
  const employees = Array.isArray(data?.employees) ? data.employees : [];
  const signature = JSON.stringify(employees.map((employee) => [employee.id, employee.name]));
  if (signature === state.employeesSignature) return;
  state.employeesSignature = signature;

  const current = String(state.filters.assigned);
  clear(els.assignedSelect);
  els.assignedSelect.append(new Option("Все доступные", "all"));
  els.assignedSelect.append(new Option("Только мои", "me"));
  for (const employee of employees) {
    const id = Number(employee?.id);
    if (!Number.isInteger(id) || id <= 0) continue;
    els.assignedSelect.append(new Option(employee.name || `Сотрудник #${id}`, String(id)));
  }

  if ([...els.assignedSelect.options].some((option) => option.value === current)) {
    els.assignedSelect.value = current;
  } else {
    state.filters.assigned = "all";
    els.assignedSelect.value = "all";
  }
}

function renderKpi(data) {
  const kpi = data?.kpi || {};
  const open = kpi.open || { count: 0, byCurrency: [] };
  const won = kpi.won || { count: 0, byCurrency: [] };
  const lost = kpi.lost || { count: 0 };
  const total = toNumber(kpi.total?.count);
  const avg = kpi.avgCheck || { available: false, byCurrency: [] };

  renderBigAmount(els.kpiOpenAmount, open.byCurrency, "0");
  els.kpiOpenMeta.textContent = open.count
    ? `${formatNumber(open.count)} ${plural(open.count, ["сделка", "сделки", "сделок"])} в работе`
    : "Открытых сделок нет";
  clear(els.kpiOpenCurrencies);
  if (total > 0) {
    addChip(els.kpiOpenCurrencies, `${formatPercent((open.count / total) * 100)} всех сделок`);
  }
  if (lost.count > 0) {
    addChip(els.kpiOpenCurrencies, `Проиграно: ${formatNumber(lost.count)}`);
  }

  els.kpiWonCount.textContent = formatNumber(won.count);
  els.kpiWonMeta.textContent = total > 0
    ? `${formatPercent((won.count / total) * 100)} от всех сделок`
    : "За период сделок нет";
  clear(els.kpiWonCurrencies);
  for (const row of Array.isArray(won.byCurrency) ? won.byCurrency.slice(0, 4) : []) {
    addChip(els.kpiWonCurrencies, formatMoney(row.amount, row.currency));
  }

  if (!avg.available || !Array.isArray(avg.byCurrency) || avg.byCurrency.length === 0) {
    clear(els.kpiAvgAmount);
    els.kpiAvgAmount.textContent = "—";
    els.kpiAvgMeta.textContent = "Нет выигранных сделок за период";
    clear(els.kpiAvgCurrencies);
    return;
  }

  renderBigAmount(els.kpiAvgAmount, avg.byCurrency, "—", { showSymbol: false });
  const dealsInAverage = avg.byCurrency.reduce((sum, row) => sum + toNumber(row.count), 0);
  els.kpiAvgMeta.textContent = `Расчёт по ${formatNumber(dealsInAverage)} ${plural(dealsInAverage, [
    "сделке",
    "сделкам",
    "сделкам",
  ])}`;
  clear(els.kpiAvgCurrencies);
  addChip(els.kpiAvgCurrencies, "Только успешные сделки");
}

function renderFunnels(data) {
  const stages = visibleStages(data);
  const groups = buildFunnelGroups(stages);
  const scope = String(data?.filters?.categoryId ?? state.filters.categoryId);
  if (state.funnelScope !== scope) {
    state.funnelScope = scope;
    state.collapsedFunnels = defaultCollapsed(scope, groups.length)
      ? new Set(groups.map((group) => String(group.categoryId)))
      : new Set();
  }
  renderFunnelList(stages, groups);
  renderFunnelCharts(groups, data);
  applyFunnelView();
}

function renderFunnelList(stages, groups) {
  clear(els.funnelChart);
  if (stages.length === 0) {
    els.funnelEmpty.hidden = false;
    return;
  }
  els.funnelEmpty.hidden = true;

  const maxCount = Math.max(1, ...stages.map((stage) => toNumber(stage.count)));
  let colorIndex = 0;

  for (const group of groups) {
    const groupKey = String(group.categoryId);
    const collapsed = state.collapsedFunnels.has(groupKey);
    const groupElement = make("div", "funnel-group");
    const bodyId = `funnel-body-${groupKey.replace(/[^\w-]/g, "-")}`;
    const head = make("button", "funnel-head");
    head.type = "button";
    head.setAttribute("aria-expanded", String(!collapsed));
    head.setAttribute("aria-controls", bodyId);

    const title = make("span", "funnel-title");
    title.append(make("span", "funnel-chevron"));
    title.append(make("span", "funnel-name", group.categoryName));
    title.append(
      make(
        "span",
        "funnel-stages",
        `${formatNumber(group.stages.length)} ${plural(group.stages.length, ["стадия", "стадии", "стадий"])}`,
      ),
    );

    const activity = make("div", "funnel-activity");
    activity.append(make("span", "funnel-track"), make("strong", "stage-count", formatNumber(group.count)));

    head.append(
      title,
      activity,
      make("span", "stage-sum", formatSums(group.sums)),
      make("span", "stage-share", formatPercent(group.share)),
    );

    const body = make("div", "funnel-body");
    body.id = bodyId;
    body.hidden = collapsed;

    head.addEventListener("click", () => {
      const wasCollapsed = state.collapsedFunnels.has(groupKey);
      if (wasCollapsed) state.collapsedFunnels.delete(groupKey);
      else state.collapsedFunnels.add(groupKey);
      body.hidden = !wasCollapsed;
      head.setAttribute("aria-expanded", String(wasCollapsed));
    });

    for (const stage of group.stages) {
      const color = portalStageColor(stage, stageColor(stage.stageId, colorIndex));
      colorIndex += 1;
      const count = toNumber(stage.count);
      const sums = formatSums(stage.sums);
      const share = formatPercent(stage.share);
      const row = make("div", `stage-row${count === 0 ? " is-empty" : ""}`);
      row.tabIndex = 0;
      row.dataset.stageName = String(stage.name || stage.stageId);
      row.dataset.categoryName = String(stage.categoryName || "");
      row.dataset.count = String(count);
      row.dataset.sums = sums;
      row.dataset.share = share;
      row.setAttribute(
        "aria-label",
        `${stage.name || stage.stageId}, ${stage.categoryName}: ${count} ${plural(count, [
          "сделка",
          "сделки",
          "сделок",
        ])}, сумма ${sums}, доля ${share}`,
      );

      const nameWrap = make("div", "stage-name");
      const dot = make("span", "stage-dot");
      dot.style.setProperty("--stage-color", color);
      const titleWrap = make("div", "stage-title-wrap");
      titleWrap.append(make("span", "stage-title", stage.name || stage.stageId));
      nameWrap.append(dot, titleWrap);

      const track = make("div", "stage-bar-track");
      const bar = make("div", "stage-bar");
      bar.style.setProperty("--stage-color", color);
      bar.style.width = count > 0 ? `${Math.max(2, (count / maxCount) * 100)}%` : "0%";
      track.append(bar);

      const activity = make("div", "stage-activity");
      activity.append(track, make("strong", "stage-count", formatNumber(count)));

      row.append(
        nameWrap,
        activity,
        make("span", "stage-sum", sums),
        make("span", "stage-share", share),
      );
      body.append(row);
    }

    groupElement.append(head, body);
    els.funnelChart.append(groupElement);
  }
}

function renderFunnelCharts(groups, data) {
  clear(els.chartStage);
  const total = groups.reduce((sum, group) => sum + toNumber(group.count), 0);
  if (groups.length === 0 || total === 0) {
    const empty = make("div", "inline-empty chart-empty");
    empty.append(make("p", "", "За выбранный период сделок нет."));
    empty.append(make("span", "", "Измените период или воронку, чтобы увидеть данные."));
    els.chartStage.append(empty);
    els.chartConclusion.hidden = true;
    els.chartConclusionText.textContent = "";
    setActive(els.chartTypeSwitch, "chartType", state.chartType);
    return;
  }

  let chart;
  let conclusion;
  if (state.chartType === "line") {
    chart = renderLineChart(data?.stageSeries);
    conclusion = lineConclusion(data?.stageSeries);
  } else if (state.chartType === "pie") {
    chart = renderPieChart(groups);
    conclusion = pieConclusion(groups);
  } else {
    chart = renderBarChart(groups);
    conclusion = barConclusion(groups);
  }
  els.chartStage.append(chart);
  els.chartConclusion.hidden = false;
  els.chartConclusionText.textContent = conclusion;
  setActive(els.chartTypeSwitch, "chartType", state.chartType);
}

function svgNode(tag, attrs = {}, text) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function wrapLabel(value, limit = 14) {
  const words = String(value || "").split(/\s+/).filter(Boolean);
  const lines = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length > limit && current) {
      lines.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines.slice(0, 2) : [""];
}

function renderBarChart(groups) {
  const rows = barSeries(groups);
  const width = 720;
  const height = 300;
  const margin = { top: 24, right: 16, bottom: 88, left: 44 };
  const plotW = width - margin.left - margin.right;
  const plotH = height - margin.top - margin.bottom;
  const max = Math.max(1, ...rows.map((row) => row.value));
  const nice = Math.max(1, Math.ceil(max / 5) * 5);
  const svg = svgNode("svg", {
    viewBox: `0 0 ${width} ${height}`,
    role: "img",
    "aria-label": "Столбчатая диаграмма: число сделок по воронкам",
  });
  svg.append(svgNode("title", {}, "Число сделок по воронкам"));

  for (const ratio of [0, 0.25, 0.5, 0.75, 1]) {
    const y = margin.top + plotH - plotH * ratio;
    svg.append(svgNode("line", { x1: margin.left, y1: y, x2: width - margin.right, y2: y, class: "chart-grid-line" }));
    svg.append(
      svgNode(
        "text",
        { x: margin.left - 8, y: y + 3, class: "chart-axis-label", "text-anchor": "end" },
        formatNumber(Math.round(nice * ratio)),
      ),
    );
  }

  const slot = plotW / Math.max(1, rows.length);
  const barW = Math.min(54, slot * 0.58);
  for (const [index, row] of rows.entries()) {
    const x = margin.left + slot * index + (slot - barW) / 2;
    const barH = (row.value / nice) * plotH;
    const y = margin.top + plotH - barH;
    const bar = svgNode("rect", { x, y, width: barW, height: Math.max(barH, 0), rx: 6, fill: row.color, class: "chart-bar" });
    bar.append(svgNode("title", {}, `${row.label}: ${formatNumber(row.value)}`));
    svg.append(bar);
    if (row.value > 0) {
      svg.append(
        svgNode(
          "text",
          { x: x + barW / 2, y: y - 7, class: "chart-bar-value", "text-anchor": "middle" },
          formatNumber(row.value),
        ),
      );
    }
    wrapLabel(row.label).forEach((line, lineIndex) => {
      svg.append(
        svgNode(
          "text",
          {
            x: x + barW / 2,
            y: margin.top + plotH + 18 + lineIndex * 13,
            class: "chart-category-label",
            "text-anchor": "middle",
          },
          line,
        ),
      );
    });
  }
  return svg;
}

function renderLineChart(series) {
  const points = lineSeries(series);
  if (points.length === 0) {
    return make("div", "inline-empty chart-empty", "Данные по стадиям не загружены.");
  }

  const width = 720;
  const height = 300;
  const margin = { top: 24, right: 16, bottom: 64, left: 44 };
  const plotW = width - margin.left - margin.right;
  const plotH = height - margin.top - margin.bottom;
  const max = Math.max(1, ...points.map((point) => point.value));
  const nice = Math.max(1, Math.ceil(max / 5) * 5);
  const svg = svgNode("svg", {
    viewBox: `0 0 ${width} ${height}`,
    role: "img",
    "aria-label": "Линейная диаграмма: число сделок по стадиям",
  });
  svg.append(svgNode("title", {}, "Число сделок по стадиям"));

  for (const ratio of [0, 0.25, 0.5, 0.75, 1]) {
    const y = margin.top + plotH - plotH * ratio;
    svg.append(svgNode("line", { x1: margin.left, y1: y, x2: width - margin.right, y2: y, class: "chart-grid-line" }));
    svg.append(
      svgNode(
        "text",
        { x: margin.left - 8, y: y + 3, class: "chart-axis-label", "text-anchor": "end" },
        formatNumber(Math.round(nice * ratio)),
      ),
    );
  }

  const x = (index) => margin.left + (points.length === 1 ? plotW / 2 : (index / (points.length - 1)) * plotW);
  const y = (value) => margin.top + plotH - (value / nice) * plotH;
  const line = points.map((point, index) => `${index === 0 ? "M" : "L"} ${x(index).toFixed(1)} ${y(point.value).toFixed(1)}`).join(" ");
  const baseline = (margin.top + plotH).toFixed(1);
  const area = [
    `M ${x(0).toFixed(1)} ${baseline}`,
    ...points.map((point, index) => `L ${x(index).toFixed(1)} ${y(point.value).toFixed(1)}`),
    `L ${x(points.length - 1).toFixed(1)} ${baseline}`,
    "Z",
  ].join(" ");
  svg.append(svgNode("path", { d: area, class: "chart-area" }));
  svg.append(svgNode("path", { d: line, class: "chart-line" }));

  for (const [index, point] of points.entries()) {
    const dot = svgNode("circle", { cx: x(index), cy: y(point.value), r: 2.6, class: "chart-dot" });
    dot.append(svgNode("title", {}, `${point.label}: ${formatNumber(point.value)}`));
    svg.append(dot);
  }

  const step = Math.max(1, Math.ceil(points.length / 6));
  for (const [index, point] of points.entries()) {
    if (index % step !== 0 && index !== points.length - 1) continue;
    wrapLabel(point.label, 12).forEach((line, lineIndex) => {
      svg.append(
        svgNode(
          "text",
          {
            x: x(index),
            y: margin.top + plotH + 18 + lineIndex * 12,
            class: "chart-axis-label",
            "text-anchor": "middle",
          },
          line,
        ),
      );
    });
  }
  return svg;
}

function polarPoint(cx, cy, radius, angleDegrees) {
  const radians = (angleDegrees * Math.PI) / 180;
  return { x: cx + radius * Math.cos(radians), y: cy + radius * Math.sin(radians) };
}

function describeDonutSlice(cx, cy, radius, inner, startAngle, endAngle) {
  const startOuter = polarPoint(cx, cy, radius, startAngle);
  const endOuter = polarPoint(cx, cy, radius, endAngle);
  const startInner = polarPoint(cx, cy, inner, endAngle);
  const endInner = polarPoint(cx, cy, inner, startAngle);
  const largeArc = endAngle - startAngle > 180 ? 1 : 0;
  return [
    `M ${startOuter.x.toFixed(2)} ${startOuter.y.toFixed(2)}`,
    `A ${radius} ${radius} 0 ${largeArc} 1 ${endOuter.x.toFixed(2)} ${endOuter.y.toFixed(2)}`,
    `L ${startInner.x.toFixed(2)} ${startInner.y.toFixed(2)}`,
    `A ${inner} ${inner} 0 ${largeArc} 0 ${endInner.x.toFixed(2)} ${endInner.y.toFixed(2)}`,
    "Z",
  ].join(" ");
}

function renderPieChart(groups) {
  const { total, slices } = pieSeries(groups);
  const width = 360;
  const height = 320;
  const cx = 160;
  const cy = 160;
  const radius = 118;
  const inner = 66;
  const svg = svgNode("svg", {
    viewBox: `0 0 ${width} ${height}`,
    role: "img",
    "aria-label": "Круговая диаграмма: доли воронок в общем числе сделок",
  });
  svg.append(svgNode("title", {}, "Доли воронок"));

  let angle = -90;
  for (const slice of slices) {
    if (slice.value <= 0) continue;
    const end = angle + (slice.value / total) * 360;
    const segment = svgNode("path", {
      d: describeDonutSlice(cx, cy, radius, inner, angle, end),
      fill: slice.color,
      class: "chart-pie-slice",
    });
    segment.append(svgNode("title", {}, `${slice.label}: ${formatPercent(slice.share)} (${formatNumber(slice.value)})`));
    svg.append(segment);
    angle = end;
  }

  svg.append(svgNode("text", { x: cx, y: cy - 2, class: "chart-pie-total", "text-anchor": "middle" }, formatNumber(total)));
  svg.append(
    svgNode(
      "text",
      { x: cx, y: cy + 18, class: "chart-pie-caption", "text-anchor": "middle" },
      plural(total, ["сделка", "сделки", "сделок"]),
    ),
  );

  const wrap = make("div", "chart-pie-wrap");
  wrap.append(svg);
  const legend = make("ul", "chart-legend-list");
  for (const slice of slices) {
    const item = make("li", "chart-legend-item");
    const dot = make("span", "chart-legend-dot");
    dot.style.background = slice.color;
    const copy = make("div", "chart-legend-copy");
    copy.append(make("span", "chart-legend-name", slice.label));
    copy.append(make("span", "chart-legend-value", `${formatNumber(slice.value)} · ${formatPercent(slice.share)}`));
    item.append(dot, copy);
    legend.append(item);
  }
  wrap.append(legend);
  return wrap;
}

function applyFunnelView() {
  state.funnelView = normalizeFunnelView(state.funnelView);
  const charts = state.funnelView === "charts";
  els.funnelListView.hidden = charts;
  els.funnelChartsView.hidden = !charts;
  for (const button of els.funnelViewSwitch.querySelectorAll("button[data-funnel-view]")) {
    const active = button.dataset.funnelView === state.funnelView;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-selected", String(active));
    button.tabIndex = active ? 0 : -1;
  }
  setActive(els.chartTypeSwitch, "chartType", state.chartType);
}

function setChartType(value) {
  state.chartType = normalizeChartType(value);
  setActive(els.chartTypeSwitch, "chartType", state.chartType);
  if (!state.data) return;
  const stages = visibleStages(state.data);
  renderFunnelCharts(buildFunnelGroups(stages), state.data);
}

function dealUrl(deal) {
  const domain = portalDomain();
  if (!domain || !deal?.dealPath) return null;
  const rawPath = String(deal.dealPath);
  const path = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
  return `https://${domain}${path}`;
}

function openDeal(deal) {
  const url = dealUrl(deal);
  if (!url) return;
  try {
    if (window.top && window.top !== window) {
      window.top.location.href = url;
      return;
    }
  } catch {
    // Cross-origin frame: fall back to a new tab.
  }
  window.open(url, "_blank", "noopener");
}

function renderDeals(data) {
  clear(els.dealsBody);
  const deals = Array.isArray(data?.recentDeals) ? data.recentDeals : [];
  const total = toNumber(data?.kpi?.total?.count);
  els.dealsEmpty.hidden = deals.length > 0;
  els.dealsMeta.textContent = deals.length
    ? `Показаны последние ${formatNumber(deals.length)}${total > deals.length ? ` из ${formatNumber(total)}` : ""}`
    : "Нет сделок за период";

  for (const deal of deals) {
    const url = dealUrl(deal);
    const row = make("tr", url ? "is-link" : "");
    if (url) {
      row.tabIndex = 0;
      row.setAttribute("role", "link");
      row.setAttribute("aria-label", `Открыть сделку «${deal.title}» в Битрикс24`);
      row.addEventListener("click", () => openDeal(deal));
      row.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          openDeal(deal);
        }
      });
    }

    const titleCell = make("td");
    titleCell.append(make("span", "deal-title", deal.title || `Сделка ${deal.id}`));
    titleCell.append(make("span", "deal-id", `#${deal.id}`));
    row.append(titleCell);

    const stageCell = make("td");
    const stageWrap = make("div", "deal-stage");
    const dot = make("span", "stage-dot");
    dot.style.setProperty(
      "--stage-color",
      portalStageColor({ color: deal.stageColor, stageId: deal.stageId }, stageColor(deal.stageId, deal.categoryId)),
    );
    const stageText = make("div", "deal-stage-text");
    stageText.append(make("span", "deal-stage-name", deal.stageName || deal.stageId));
    stageText.append(make("span", "deal-funnel", deal.categoryName || `Воронка ${deal.categoryId}`));
    stageWrap.append(dot, stageText);
    stageCell.append(stageWrap);
    row.append(stageCell);

    const amountCell = make("td", "align-right");
    const amount = make("span", `deal-amount${deal.currency === "—" ? " is-empty" : ""}`, formatMoney(deal.amount, deal.currency));
    amountCell.append(amount);
    if (deal.currency === "—") amountCell.append(make("span", "deal-currency-note", "без валюты"));
    row.append(amountCell);

    row.append(make("td", "deal-person", deal.assignedName || "Не назначен"));
    row.append(make("td", "deal-date", formatDateTime(deal.createdAt, data?.identity?.timeZone)));
    els.dealsBody.append(row);
  }
}

function renderUpdated(data) {
  const meta = data?.meta || {};
  const timeZone = data?.identity?.timeZone;
  els.portalDot.classList.toggle("is-offline", Boolean(meta.warning));

  if (!meta.updatedAt) {
    els.updatedLabel.textContent = "Данные ещё не загружены";
    return;
  }

  const updated = `Обновлено ${formatTime(meta.updatedAt, timeZone)}`;
  const age = formatRelative(meta.ageMs);
  if (meta.building) {
    els.updatedLabel.textContent = `${updated}${age ? ` · ${age}` : ""} · обновляю данные…`;
  } else {
    els.updatedLabel.textContent = `${updated}${age ? ` · ${age}` : ""}`;
  }
}

function renderNoticeFromData(data) {
  const meta = data?.meta || {};
  const messages = Array.isArray(data?.warnings?.messages) ? data.warnings.messages.filter(Boolean) : [];
  if (meta.warning) {
    const suffix = meta.updatedAt
      ? ` Показаны данные от ${formatTime(meta.updatedAt, data?.identity?.timeZone)}.`
      : "";
    showNotice([`${meta.warning}${suffix}`, ...messages].join(" "), "error");
  } else if (messages.length > 0) {
    showNotice(messages.join(" "), "warning");
  } else if (meta.truncated) {
    showNotice("Выборка сделок ограничена. Сузьте период или воронку, чтобы увидеть полную картину.", "warning");
  } else {
    hideNotice();
  }
}

function renderAll(data) {
  showDashboard();
  renderChrome(data);
  renderCategories(data);
  renderEmployees(data);
  renderKpi(data);
  renderFunnels(data);
  renderDeals(data);
  renderUpdated(data);
  renderNoticeFromData(data);
  notifyFrameHeight();
}

function showTooltip(row) {
  const title = row.dataset.stageName || "Стадия";
  const category = row.dataset.categoryName || "";
  const count = row.dataset.count || "0";
  const sums = row.dataset.sums || "0";
  const share = row.dataset.share || "0%";

  clear(els.tooltip);
  els.tooltip.append(make("strong", "", title));
  if (category) els.tooltip.append(make("span", "", category));
  els.tooltip.append(make("span", "", `Сделок: ${count} · Доля: ${share}`));
  els.tooltip.append(make("span", "", `Сумма: ${sums}`));
  els.tooltip.hidden = false;

  const rect = row.getBoundingClientRect();
  const width = els.tooltip.offsetWidth;
  const height = els.tooltip.offsetHeight;
  const left = Math.min(Math.max(12, rect.left + 20), window.innerWidth - width - 12);
  let top = rect.bottom + 8;
  if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 8);
  els.tooltip.style.left = `${left}px`;
  els.tooltip.style.top = `${top}px`;
}

function hideTooltip() {
  els.tooltip.hidden = true;
}

function applyFilters() {
  const next = readFilters();
  if (!next) return;

  const same = JSON.stringify(next) === JSON.stringify(state.filters);
  if (same && state.data) return;

  state.filters = next;
  state.data = null;
  stopPoll();
  hideNotice();
  defaultFilterNote();
  showLoadingState();
  loadAnalytics();
}

function setPeriod(preset) {
  if (!PERIOD_PRESETS.has(preset)) return;
  setActive(els.periodPresets, "preset", preset);
  els.customDates.hidden = preset !== "custom";

  if (preset === "custom") {
    if (!els.dateTo.value) els.dateTo.value = todayInputValue();
    if (!els.dateFrom.value) els.dateFrom.value = addDaysInput(els.dateTo.value, -29);
  }

  applyFilters();
}

let lastFrameHeight = 0;

function notifyFrameHeight() {
  if (window.parent === window) return;
  const height = Math.ceil(Math.max(document.body.scrollHeight, document.documentElement.scrollHeight));
  if (!height || Math.abs(height - lastFrameHeight) < 2) return;
  lastFrameHeight = height;
  window.parent.postMessage({ type: "vibe:resize", height }, "*");
}

function bindEvents() {
  els.periodPresets.addEventListener("click", (event) => {
    const button = event.target.closest?.("button[data-preset]");
    if (button) setPeriod(button.dataset.preset);
  });

  els.assignedSelect.addEventListener("change", applyFilters);

  els.funnelSelect.addEventListener("change", applyFilters);
  els.limitSelect.addEventListener("change", applyFilters);

  els.funnelViewSwitch.addEventListener("click", (event) => {
    const button = event.target.closest?.("button[data-funnel-view]");
    if (!button) return;
    state.funnelView = normalizeFunnelView(button.dataset.funnelView);
    applyFunnelView();
  });

  els.chartTypeSwitch.addEventListener("click", (event) => {
    const button = event.target.closest?.("button[data-chart-type]");
    if (!button) return;
    setChartType(button.dataset.chartType);
  });

  const datesChanged = debounce(applyFilters, 250);
  els.dateFrom.addEventListener("change", datesChanged);
  els.dateTo.addEventListener("change", datesChanged);

  els.refreshButton.addEventListener("click", () => {
    hideNotice();
    loadAnalytics({ force: true });
  });

  els.retryButton.addEventListener("click", () => {
    els.errorState.hidden = true;
    showLoadingState();
    loadAnalytics({ force: true });
  });

  els.funnelChart.addEventListener("pointerover", (event) => {
    const row = event.target.closest?.(".stage-row");
    if (row) showTooltip(row);
  });
  els.funnelChart.addEventListener("pointerout", (event) => {
    const row = event.target.closest?.(".stage-row");
    if (row && (!event.relatedTarget || !row.contains(event.relatedTarget))) hideTooltip();
  });
  els.funnelChart.addEventListener("focusin", (event) => {
    const row = event.target.closest?.(".stage-row");
    if (row) showTooltip(row);
  });
  els.funnelChart.addEventListener("focusout", hideTooltip);

  window.addEventListener("scroll", hideTooltip, { passive: true });
  window.addEventListener("resize", debounce(notifyFrameHeight, 120));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || state.fetching) return;
    if (state.lastStatus === 202 || state.data?.meta?.building) loadAnalytics({ polling: true });
  });

  if ("ResizeObserver" in window) {
    const observer = new ResizeObserver(debounce(notifyFrameHeight, 120));
    observer.observe(document.body);
  }
}

function init() {
  els.dateTo.value = todayInputValue();
  els.dateFrom.value = addDaysInput(els.dateTo.value, -29);
  setActive(els.periodPresets, "preset", "30d");
  els.assignedSelect.value = "all";
  bindEvents();
  applyFunnelView();
  defaultFilterNote();
  loadMeta();
  loadAnalytics();
  window.addEventListener("load", notifyFrameHeight);
  if (document.fonts?.ready) document.fonts.ready.then(notifyFrameHeight).catch(() => {});
}

init();
