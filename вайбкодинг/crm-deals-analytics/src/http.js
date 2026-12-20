import { readFile } from "node:fs/promises";
import path from "node:path";

const MIME_BY_EXT = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
};

function frameAncestors(portalDomain) {
  const origins = ["'self'", "https://vibecode.bitrix24.tech"];
  const domain = String(portalDomain || "").trim();
  if (domain) origins.push(`https://${domain}`);
  return [...new Set(origins)].join(" ");
}

export function applySecurityHeaders(res, { portalDomain = "" } = {}) {
  const domain = String(portalDomain || "").trim();
  const imgSources = ["'self'", "data:"];
  if (domain) imgSources.push(`https://${domain}`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "geolocation=(), microphone=(), camera=()");
  res.setHeader("Strict-Transport-Security", "max-age=31536000");
  res.setHeader(
    "Content-Security-Policy",
    `default-src 'self'; script-src 'self'; style-src 'self'; img-src ${imgSources.join(" ")}; font-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors ${frameAncestors(domain)}; base-uri 'self'; form-action 'self'`,
  );
}

export function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(text),
  });
  res.end(text);
}

export function sendText(res, status, text, contentType = "text/plain; charset=utf-8") {
  res.writeHead(status, {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(text),
  });
  res.end(text);
}

function safeDecode(value) {
  try {
    return decodeURIComponent(String(value));
  } catch {
    return String(value);
  }
}

export function parseVisitor(req) {
  const authorizationRaw = String(req.headers["x-vibe-authorization"] || "").trim();
  const authorization = /^Bearer\s+\S+$/i.test(authorizationRaw) ? authorizationRaw : "";
  return {
    authorization,
    userId: String(req.headers["x-vibe-user-id"] || "").trim(),
    name: safeDecode(req.headers["x-vibe-user-name-encoded"] || "").trim(),
    role: String(req.headers["x-vibe-user-role"] || "").trim(),
  };
}

export function parseFilters(url) {
  const get = (name) => url.searchParams.get(name);
  return {
    preset: get("preset") || "30d",
    from: get("from") || null,
    to: get("to") || null,
    categoryId: get("categoryId") ?? "all",
    assigned: get("assigned") || "all",
    limit: get("limit") || "20",
  };
}

export function isForce(url) {
  const value = String(url.searchParams.get("force") || "").toLowerCase();
  return value === "1" || value === "true" || value === "yes";
}

export async function serveStatic(req, res, publicDir, pathname) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendText(res, 405, "Method Not Allowed");
    return;
  }

  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    sendText(res, 400, "Bad request");
    return;
  }

  const normalized = decoded.replace(/\\/g, "/");
  const rel = normalized === "/" || normalized === "" ? "index.html" : normalized.replace(/^\/+/, "");
  const segments = rel.split("/");
  if (!rel || segments.some((segment) => segment === "" || segment.startsWith("."))) {
    sendText(res, 403, "Forbidden");
    return;
  }

  const root = path.resolve(publicDir);
  const filePath = path.resolve(root, rel);
  const inside = filePath === root || filePath.startsWith(root + path.sep);
  if (!inside) {
    sendText(res, 403, "Forbidden");
    return;
  }

  try {
    const file = await readFile(filePath);
    const type = MIME_BY_EXT[path.extname(filePath).toLowerCase()] || "application/octet-stream";
    res.writeHead(200, {
      "Content-Type": type,
      "Cache-Control": type.startsWith("text/html") ? "no-cache" : "public, max-age=300",
      "Content-Length": file.length,
    });
    res.end(req.method === "HEAD" ? undefined : file);
  } catch {
    sendText(res, 404, "Not found");
  }
}
