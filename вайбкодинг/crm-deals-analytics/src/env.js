import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export function loadEnvUpwards(startDir, maxLevels = 4) {
  const environmentKeys = new Set(Object.keys(process.env));
  let dir = path.resolve(startDir);

  for (let level = 0; level <= maxLevels; level += 1) {
    const file = path.join(dir, ".env");
    if (existsSync(file)) {
      try {
        for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
          const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line.trim());
          if (!match || environmentKeys.has(match[1])) continue;
          process.env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, "$2");
        }
      } catch {
        // An unreadable file is treated as absent; the server still starts.
      }
      return file;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  return null;
}

export function normalizePortalDomain(value) {
  let raw = String(value || "").trim();
  if (!raw) return "";
  raw = raw.replace(/^https?:\/\//i, "");
  raw = raw.split(/[/?#]/)[0].trim();
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::\d{1,5})?$/.test(raw)) return "";
  return raw;
}

function normalizeBaseUrl(value) {
  const raw = String(value || "").trim().replace(/\/+$/, "");
  if (!raw) return "";
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    return url.href.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

export function getConfig(env = process.env) {
  const apiKey = String(env.BITRIX_API_KEY || "").trim();
  const baseUrl = normalizeBaseUrl(env.BITRIX_API_BASE_URL);
  const portalDomain = normalizePortalDomain(env.BITRIX_PORTAL_DOMAIN);
  const vibeAppKey = String(env.VIBE_APP_KEY || "").trim();
  const requestedPort = Number(env.PORT);
  const port = Number.isInteger(requestedPort) && requestedPort > 0 && requestedPort <= 65_535 ? requestedPort : 3000;
  const requestedTimeout = Number(env.PORTAL_TIMEOUT_MS);
  const portalTimeoutMs = Number.isFinite(requestedTimeout) && requestedTimeout > 0 ? requestedTimeout : 180_000;
  // Owner mode lets the server answer portal queries with its own app key when the
  // gateway did not pass a visitor session (direct app URL, Code-tab preview).
  // It stays on unless explicitly disabled: a strict deployment sets
  // ALLOW_OWNER_MODE=false and then requires X-Vibe-Authorization.
  const allowOwnerMode = String(env.ALLOW_OWNER_MODE ?? "").trim().toLowerCase() !== "false";

  return {
    apiKey,
    vibeAppKey,
    baseUrl,
    portalDomain,
    port,
    portalTimeoutMs,
    allowOwnerMode,
    keyPresent: Boolean(apiKey && baseUrl),
    perUserReady: Boolean(vibeAppKey && baseUrl),
  };
}
