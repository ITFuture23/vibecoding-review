// Standalone operator command. Never expose this metadata via the dashboard.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPortalClient } from "../src/portal.js";

const policies = new Set(["OWNER_ONLY", "NAMED_USERS", "DEPARTMENT", "PORTAL", "AUTHENTICATED", "PUBLIC"]);

export async function collectReviewInfo(env, fetchImpl = globalThis.fetch) {
  const key = String(env.VIBE_APP_KEY || "").trim();
  if (!key) throw new Error("Missing application key");
  const client = createPortalClient({
    baseUrl: "https://vibecode.bitrix24.tech/v1",
    apiKey: key,
    fetchImpl,
    timeoutMs: 15_000,
    logger: {},
  });
  const { type, accessMode, scopes } = await client.fetchMe();
  if (!["oauth_app", "personal", "management"].includes(type) ||
      !["READONLY", "READWRITE"].includes(accessMode) ||
      !Array.isArray(scopes) ||
      !scopes.every(scope => typeof scope === "string" && /^[a-z0-9._:*-]{1,100}$/i.test(scope)
        && !/^vibe_(app|api|session)_/i.test(scope) && scope !== key)) {
    throw new Error("Unexpected key metadata");
  }
  const result = { me: { type, accessMode, scopes } };
  const serverId = String(env.VIBE_SERVER_ID || "").trim();
  if (serverId && /^[a-z0-9_-]+$/i.test(serverId)) {
    try {
      const { data } = await client.request(`/infra/servers/${serverId}`);
      if (policies.has(data?.accessPolicy)) result.accessPolicy = data.accessPolicy;
    } catch {
      // Some application keys cannot read infrastructure. Keep the verified fields only.
    }
  }
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await collectReviewInfo(process.env);
    console.log(JSON.stringify(result, null, 2));
    if (result.me.type !== "oauth_app" || result.me.accessMode !== "READONLY") {
      console.error("Проверьте тип ключа приложения и режим READONLY перед сдачей.");
      process.exitCode = 1;
    }
    if (!result.accessPolicy) {
      console.error("Политика доступа не получена. Сверьте accessPolicy в карточке опубликованного сервера.");
      process.exitCode = 1;
    }
  } catch {
    console.error("Не удалось проверить рабочий ключ. Проверьте VIBE_APP_KEY и доступ к Вайбкоду.");
    process.exitCode = 1;
  }
}
