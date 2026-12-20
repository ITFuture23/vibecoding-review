const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export class InvalidPeriodError extends Error {
  constructor(message) {
    super(message);
    this.name = "InvalidPeriodError";
    this.code = "INVALID_PERIOD";
  }
}

function pad(value) {
  return String(value).padStart(2, "0");
}

function dateParts(dateString) {
  const match = DATE_RE.exec(dateString);
  if (!match) return null;
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

function formatDateUtc(date) {
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

export function isDateString(value) {
  if (typeof value !== "string") return false;
  const parts = dateParts(value);
  if (!parts) return false;
  if (parts.month < 1 || parts.month > 12 || parts.day < 1) return false;
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  return (
    date.getUTCFullYear() === parts.year &&
    date.getUTCMonth() === parts.month - 1 &&
    date.getUTCDate() === parts.day
  );
}

function requireDateString(value, field) {
  if (!isDateString(value)) {
    throw new InvalidPeriodError(`Некорректная дата в поле «${field}».`);
  }
  return value;
}

export function addDays(dateString, amount) {
  const parts = dateParts(requireDateString(dateString, "дата"));
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + amount));
  return formatDateUtc(date);
}

export function normalizeTimeZone(timeZone) {
  if (typeof timeZone === "string" && timeZone.trim()) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date());
      return timeZone;
    } catch {
      // Fall through to the portal default.
    }
  }
  return "Europe/Moscow";
}

const zonedDateFormatters = new Map();

function zonedDateFormatter(timeZone) {
  const zone = normalizeTimeZone(timeZone);
  let formatter = zonedDateFormatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    zonedDateFormatters.set(zone, formatter);
  }
  return formatter;
}

export function todayInZone(now, timeZone) {
  const parts = zonedDateFormatter(timeZone).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function timeZoneOffsetMs(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const hour = values.hour === "24" ? "00" : values.hour;
  const asUtc = Date.UTC(
    Number(values.year),
    Number(values.month) - 1,
    Number(values.day),
    Number(hour),
    Number(values.minute),
    Number(values.second),
  );
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

function zonedMidnightUtc(dateString, timeZone) {
  const parts = dateParts(requireDateString(dateString, "дата"));
  const target = Date.UTC(parts.year, parts.month - 1, parts.day, 0, 0, 0, 0);
  let offset = timeZoneOffsetMs(new Date(target), timeZone);
  let timestamp = target - offset;
  // A second pass settles the offset when the first guess crossed a DST change.
  offset = timeZoneOffsetMs(new Date(timestamp), timeZone);
  timestamp = target - offset;
  return new Date(timestamp);
}

export function toOffsetIso(date, timeZone) {
  const zone = normalizeTimeZone(timeZone);
  const offset = timeZoneOffsetMs(date, zone);
  const local = new Date(date.getTime() + offset);
  const sign = offset >= 0 ? "+" : "-";
  const abs = Math.abs(offset);
  const hours = Math.floor(abs / 3_600_000);
  const minutes = Math.floor((abs % 3_600_000) / 60_000);
  return (
    `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}` +
    `T${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}:${pad(local.getUTCSeconds())}` +
    `${sign}${pad(hours)}:${pad(minutes)}`
  );
}

function firstOfMonth(dateString, monthShift = 0) {
  const parts = dateParts(requireDateString(dateString, "дата"));
  const date = new Date(Date.UTC(parts.year, parts.month - 1 + monthShift, 1));
  return formatDateUtc(date);
}

function formatRu(dateString) {
  const parts = dateParts(dateString);
  return parts ? `${pad(parts.day)}.${pad(parts.month)}.${parts.year}` : dateString;
}

const PRESET_LABELS = {
  today: "Сегодня",
  "7d": "Последние 7 дней",
  "30d": "Последние 30 дней",
  month: "Текущий месяц",
  prevmonth: "Прошлый месяц",
  custom: "Произвольный период",
};

export function resolvePeriod(input, now = new Date(), timeZone = "Europe/Moscow") {
  const zone = normalizeTimeZone(timeZone);
  const preset = typeof input?.preset === "string" && input.preset ? input.preset : "30d";
  if (!PRESET_LABELS[preset]) {
    throw new InvalidPeriodError("Неизвестный период.");
  }

  const today = todayInZone(now, zone);
  let fromDate;
  let toDate;

  if (preset === "today") {
    fromDate = today;
    toDate = today;
  } else if (preset === "7d" || preset === "30d") {
    const days = preset === "7d" ? 7 : 30;
    fromDate = addDays(today, -(days - 1));
    toDate = today;
  } else if (preset === "month") {
    fromDate = firstOfMonth(today, 0);
    toDate = today;
  } else if (preset === "prevmonth") {
    fromDate = firstOfMonth(today, -1);
    toDate = addDays(firstOfMonth(today, 0), -1);
  } else {
    fromDate = requireDateString(input?.from, "Начало периода");
    toDate = requireDateString(input?.to, "Конец периода");
    if (fromDate > toDate) {
      throw new InvalidPeriodError("Дата начала не может быть позже даты окончания.");
    }
  }

  return {
    preset,
    fromDate,
    toDate,
    fromIso: toOffsetIso(zonedMidnightUtc(fromDate, zone), zone),
    toIso: toOffsetIso(zonedMidnightUtc(addDays(toDate, 1), zone), zone),
    label: PRESET_LABELS[preset],
    rangeLabel: `${formatRu(fromDate)} — ${formatRu(toDate)}`,
    timeZone: zone,
  };
}
