import http from "node:http";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { getConfig, loadEnvUpwards } from "./src/env.js";
import {
  applySecurityHeaders,
  isForce,
  parseFilters,
  parseVisitor,
  sendJson,
  serveStatic,
} from "./src/http.js";
import { HTTP_BY_KIND, createPortalClient, failureText } from "./src/portal.js";
import { InvalidFiltersError, createAnalyticsService, normalizeFilters } from "./src/service.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_VERSION = "1.0.0";
const SESSION_COOKIE = "itf_crm_session";
const SESSION_TTL_MS = 8 * 60 * 60_000;
const MAX_SESSIONS = 1000;
const sessions = new Map();

function parseCookies(req) {
  const header = String(req.headers.cookie || "");
  const result = {};
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator <= 0) continue;
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (!name) continue;
    try {
      result[name] = decodeURIComponent(value);
    } catch {
      result[name] = value;
    }
  }
  return result;
}

function pruneSessions(now = Date.now()) {
  for (const [id, session] of sessions) {
    if (now - session.seenAt > SESSION_TTL_MS) sessions.delete(id);
  }
  if (sessions.size <= MAX_SESSIONS) return;
  const oldest = [...sessions.entries()].sort((left, right) => left[1].seenAt - right[1].seenAt);
  for (const [id] of oldest.slice(0, sessions.size - MAX_SESSIONS)) sessions.delete(id);
}

function createSession(visitor) {
  if (!visitor?.authorization) return null;
  const id = randomBytes(24).toString("hex");
  sessions.set(id, {
    authorization: visitor.authorization,
    userId: visitor.userId || "",
    name: visitor.name || "",
    role: visitor.role || "",
    seenAt: Date.now(),
  });
  pruneSessions();
  return id;
}

function getSessionVisitor(req) {
  const id = parseCookies(req)[SESSION_COOKIE];
  if (!id) return null;
  const session = sessions.get(id);
  if (!session) return null;
  if (Date.now() - session.seenAt > SESSION_TTL_MS) {
    sessions.delete(id);
    return null;
  }
  session.seenAt = Date.now();
  return {
    authorization: session.authorization,
    userId: session.userId,
    name: session.name,
    role: session.role,
  };
}

function setSessionCookie(req, res, id) {
  const forwardedProto = String(req.headers["x-forwarded-proto"] || "")
    .split(",")[0]
    .trim()
    .toLowerCase();
  const secure = Boolean(req.socket.encrypted) || forwardedProto === "https";
  res.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(
      SESSION_TTL_MS / 1000,
    )}${secure ? "; Secure" : ""}`,
  );
}

function isDocumentRequest(req, url) {
  return req.method === "GET" && (url.pathname === "/" || url.pathname.endsWith(".html"));
}

function resolveVisitor(req) {
  const headerVisitor = parseVisitor(req);
  if (headerVisitor.authorization) return headerVisitor;
  return getSessionVisitor(req) || headerVisitor;
}

export function createDefaultService(config) {
  return createAnalyticsService({
    clientFactory: (visitor = {}) => {
      const perUser = Boolean(visitor.authorization && config.vibeAppKey);
      return createPortalClient({
        baseUrl: config.baseUrl,
        apiKey: perUser ? config.vibeAppKey : config.apiKey,
        authorization: perUser ? visitor.authorization : "",
        timeoutMs: config.portalTimeoutMs,
        logger: console,
      });
    },
    config: {
      keyPresent: config.keyPresent,
      portalDomain: config.portalDomain,
    },
    logger: console,
  });
}

function methodNotAllowed(res) {
  sendJson(res, 405, { error: "Метод не поддерживается.", kind: "method_not_allowed" });
}

export function createAppServer({ service, config, publicDir = path.join(__dirname, "public") }) {
  return http.createServer(async (req, res) => {
    applySecurityHeaders(res, config);

    let url;
    try {
      url = new URL(req.url, "http://localhost");
    } catch {
      sendJson(res, 400, { error: "Некорректный адрес запроса.", kind: "bad_request" });
      return;
    }

    const headerVisitor = parseVisitor(req);
    let visitor = headerVisitor;
    if (isDocumentRequest(req, url) && headerVisitor.authorization) {
      const sessionId = createSession(headerVisitor);
      if (sessionId) setSessionCookie(req, res, sessionId);
    } else if (!headerVisitor.authorization) {
      visitor = getSessionVisitor(req) || headerVisitor;
    }

    try {
      if (url.pathname.startsWith("/api/")) {
        if (url.pathname === "/api/health") {
          if (req.method !== "GET") return methodNotAllowed(res);
          sendJson(res, 200, {
            ...service.getHealth(),
            baseConfigured: Boolean(config.baseUrl),
            authRequired: config.allowOwnerMode === false,
            authenticated: Boolean(visitor.authorization),
            perUserReady: Boolean(config.vibeAppKey),
            version: APP_VERSION,
          });
          return;
        }

        if (url.pathname === "/api/meta") {
          if (req.method !== "GET") return methodNotAllowed(res);
          sendJson(res, 200, {
            ...service.getMeta(),
            keyPresent: config.keyPresent !== false,
            baseConfigured: Boolean(config.baseUrl),
            auth: {
              required: config.allowOwnerMode === false,
              authenticated: Boolean(visitor.authorization),
              userId: /^\d+$/.test(String(visitor.userId || "")) ? Number(visitor.userId) : null,
              perUserReady: Boolean(config.vibeAppKey),
            },
            version: APP_VERSION,
          });
          return;
        }

        if (url.pathname === "/api/analytics") {
          if (req.method !== "GET") return methodNotAllowed(res);
          if (!config.keyPresent) {
            sendJson(res, HTTP_BY_KIND.no_key, {
              error: failureText({ kind: "no_key" }),
              kind: "no_key",
              code: null,
              meta: null,
            });
            return;
          }

          if (visitor.authorization && !config.vibeAppKey) {
            sendJson(res, HTTP_BY_KIND.per_user_unavailable, {
              error: failureText({ kind: "per_user_unavailable" }),
              kind: "per_user_unavailable",
              code: "VIBE_APP_KEY_MISSING",
              meta: null,
            });
            return;
          }

          if (config.allowOwnerMode === false && !visitor.authorization) {
            sendJson(res, 401, {
              error: "Войдите в Битрикс24, чтобы открыть аналитику.",
              kind: "auth_required",
              code: "AUTH_REQUIRED",
              meta: null,
            });
            return;
          }

          let filters;
          try {
            filters = normalizeFilters(parseFilters(url));
          } catch (error) {
            sendJson(res, 400, {
              error: error instanceof InvalidFiltersError ? error.message : "Некорректные параметры фильтра.",
              kind: "invalid_filters",
              code: error?.code ?? null,
              meta: null,
            });
            return;
          }

          const result = service.getAnalytics({
            filters,
            visitor,
            force: isForce(url),
          });
          sendJson(res, result.status, result.body);
          return;
        }

        sendJson(res, 404, { error: "Маршрут не найден.", kind: "not_found" });
        return;
      }

      await serveStatic(req, res, publicDir, url.pathname);
    } catch (error) {
      console.error(`[server] ${req.method} ${url.pathname} failed: ${error?.message || "unknown error"}`);
      if (!res.headersSent) {
        sendJson(res, 500, { error: "Внутренняя ошибка приложения.", kind: "internal" });
      } else {
        res.end();
      }
    }
  });
}

async function main() {
  const keyFromEnvironment = Boolean(process.env.BITRIX_API_KEY);
  const envFile = loadEnvUpwards(__dirname);
  const config = getConfig(process.env);

  console.log(
    config.keyPresent
      ? `portal key loaded from ${keyFromEnvironment ? "the environment" : envFile}`
      : `NO portal key: ${
          envFile ? `${envFile} has no BITRIX_API_KEY` : "no .env found and none in the environment"
        } — /api/* will report the missing key until it appears`,
  );
  console.log(
    config.vibeAppKey
      ? "per-user portal access: configured (VIBE_APP_KEY is set)"
      : "per-user portal access: NOT configured — set VIBE_APP_KEY to read the portal as the signed-in employee",
  );

  const service = createDefaultService(config);
  const server = createAppServer({ service, config });

  server.on("error", (error) => {
    console.error(`[server] failed to start: ${error?.message || "unknown error"}`);
    process.exitCode = 1;
  });

  server.listen(config.port, () => {
    console.log(`CRM deals analytics listening on ${config.port}`);
  });

  const stop = () => {
    server.close(() => process.exit(0));
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((error) => {
    console.error(`[server] startup failed: ${error?.message || "unknown error"}`);
    process.exitCode = 1;
  });
}
