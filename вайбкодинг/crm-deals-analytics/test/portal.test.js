import test from "node:test";
import assert from "node:assert/strict";

import {
  createPortalClient,
  failureText,
  toPortalError,
} from "../src/portal.js";

const silent = { info() {}, warn() {}, error() {}, debug() {} };

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function makeClient(fetchImpl, extra = {}) {
  return createPortalClient({
    baseUrl: "https://proxy.example/v1",
    apiKey: "test-key",
    logger: silent,
    fetchImpl,
    ...extra,
  });
}

test("request sends the app key, visitor bearer and unwraps data with meta", async () => {
  let captured = null;
  const client = makeClient(async (url, options) => {
    captured = { url, options };
    return jsonResponse({ success: true, data: { id: 42 }, meta: { hasMore: false } });
  }, { authorization: "Bearer vibe_session_test" });

  const result = await client.request("/me");

  assert.equal(captured.url, "https://proxy.example/v1/me");
  assert.equal(captured.options.headers["X-Api-Key"], "test-key");
  assert.equal(captured.options.headers.Authorization, "Bearer vibe_session_test");
  assert.deepEqual(result, { data: { id: 42 }, meta: { hasMore: false } });
});

test("CRM requests use the v2 mode while user requests do not", async () => {
  const calls = [];
  const client = makeClient(async (url, options) => {
    calls.push({ url, options });
    return jsonResponse({ success: true, data: [] });
  });

  await client.request("/deals/search", { method: "POST", body: { filter: {} } });
  await client.request("/users");

  assert.equal(calls[0].options.headers["X-Crm-Api"], "v2");
  assert.equal(calls[1].options.headers["X-Crm-Api"], undefined);
});

test("a v3-unsupported CRM response is retried once in v2 mode", async () => {
  let calls = 0;
  const headers = [];
  const client = makeClient(async (_url, options) => {
    calls += 1;
    headers.push(options.headers);
    if (calls === 1) {
      return jsonResponse(
        {
          success: false,
          error: {
            code: "CRM_V3_UNSUPPORTED",
            message: "CRM REST v3 is not available",
            details: { retryWith: { header: "X-Crm-Api", value: "v2" } },
          },
        },
        422,
      );
    }
    return jsonResponse({ success: true, data: [] });
  });

  const result = await client.request("/deals/search", { method: "POST", body: { filter: {} } });

  assert.equal(calls, 2);
  assert.equal(headers[0]["X-Crm-Api"], "v2");
  assert.equal(headers[1]["X-Crm-Api"], "v2");
  assert.deepEqual(result.data, []);
});

test("request builds query parameters and skips empty values", async () => {
  let capturedUrl = "";
  const client = makeClient(async (url) => {
    capturedUrl = url;
    return jsonResponse({ success: true, data: [] });
  });

  await client.request("/users", { params: { limit: 50, offset: 0, empty: null, missing: undefined } });

  assert.match(capturedUrl, /\/users\?limit=50&offset=0$/);
});

test("portal errors are classified by error.code, not by HTTP status alone", () => {
  const scope = toPortalError(403, {
    success: false,
    error: { code: "SCOPE_DENIED", message: "This endpoint requires 'crm' scope" },
  });
  assert.equal(scope.kind, "scope_denied");
  assert.equal(scope.scope, "crm");

  const missing = toPortalError(401, { success: false, error: { code: "TOKEN_MISSING" } });
  assert.equal(missing.kind, "no_portal_access");

  const access = toPortalError(403, {
    success: false,
    error: { code: "BITRIX_ACCESS_DENIED", message: "Access denied" },
  });
  assert.equal(access.kind, "access_denied");

  const rate = toPortalError(429, { success: false, error: { code: "RATE_LIMITED" } });
  assert.equal(rate.kind, "rate_limited");
});

test("flat error envelopes are parsed too", () => {
  const error = toPortalError(403, {
    success: false,
    error: "Key does not have required scope: crm",
    code: "SCOPE_DENIED",
  });

  assert.equal(error.kind, "scope_denied");
  assert.equal(error.scope, "crm");
});

test("an expired visitor session is distinguished from a key refusal", () => {
  const session = toPortalError(
    401,
    { success: false, error: { code: "SESSION_EXPIRED", message: "Session expired" } },
    { hasAuthorization: true },
  );
  assert.equal(session.kind, "session_expired");

  const key = toPortalError(
    401,
    { success: false, error: { code: "INVALID_API_KEY", message: "Invalid key" } },
    { hasAuthorization: true },
  );
  assert.equal(key.kind, "denied");
});

test("a refused request throws a typed PortalError with status and scope", async () => {
  const client = makeClient(async () =>
    jsonResponse(
      { success: false, error: { code: "BITRIX_ACCESS_DENIED", message: "Access denied" } },
      403,
    ),
  );

  await assert.rejects(
    () => client.request("/deals/search", { method: "POST", body: {} }),
    (error) => error.kind === "access_denied" && error.status === 403,
  );
});

test("a read is retried once on 429 with Retry-After", async () => {
  let calls = 0;
  const client = makeClient(async () => {
    calls += 1;
    if (calls === 1) {
      return jsonResponse(
        { success: false, error: { code: "RATE_LIMITED", message: "too many" } },
        429,
        { "retry-after": "0" },
      );
    }
    return jsonResponse({ success: true, data: [] });
  });

  const result = await client.request("/deals");

  assert.equal(calls, 2);
  assert.deepEqual(result.data, []);
});

test("deal pagination follows meta.hasMore and offsets by actual row count", async () => {
  const bodies = [];
  const client = makeClient(async (_url, options) => {
    const body = JSON.parse(options.body);
    bodies.push(body);
    if (body.offset === 0) {
      return jsonResponse({
        success: true,
        data: [{ id: 1 }, { id: 2 }],
        meta: { hasMore: true, total: 3 },
      });
    }
    return jsonResponse({
      success: true,
      data: [{ id: 3 }],
      meta: { hasMore: false, total: 3 },
    });
  });

  const result = await client.fetchAllDeals({ createdAt: { $gte: "2026-12-01" } }, { pageSize: 2 });

  assert.deepEqual(result.deals.map((deal) => deal.id), [1, 2, 3]);
  assert.equal(result.pages, 2);
  assert.equal(result.truncated, false);
  assert.equal(bodies[0].offset, 0);
  assert.equal(bodies[1].offset, 2);
  assert.equal(bodies[0].sort.createdAt, "desc");
  assert.equal(bodies[0].withTotal, true);
});

test("deal pagination reports truncation at the safety cap", async () => {
  const client = makeClient(async () =>
    jsonResponse({
      success: true,
      data: [{ id: 1 }, { id: 2 }],
      meta: { hasMore: true, total: 99 },
    }),
  );

  const result = await client.fetchAllDeals({}, { pageSize: 2, maxRecords: 2 });

  assert.equal(result.deals.length, 2);
  assert.equal(result.truncated, true);
});

test("stage dictionaries use the DEAL_STAGE_N convention for additional funnels", async () => {
  let capturedBody = null;
  const client = makeClient(async (_url, options) => {
    capturedBody = JSON.parse(options.body);
    return jsonResponse({ success: true, data: [{ statusId: "C7:NEW" }], meta: { hasMore: false } });
  });

  const stages = await client.fetchStages(7);

  assert.equal(capturedBody.filter.entityId, "DEAL_STAGE_7");
  assert.equal(stages.length, 1);
});

test("user list pagination collects all employees", async () => {
  const urls = [];
  const client = makeClient(async (url) => {
    urls.push(url);
    if (url.includes("offset=0")) {
      return jsonResponse({
        success: true,
        data: [{ id: 1 }, { id: 2 }],
        meta: { hasMore: true, total: 3 },
      });
    }
    return jsonResponse({ success: true, data: [{ id: 3 }], meta: { hasMore: false, total: 3 } });
  });

  const users = await client.fetchUsers();

  assert.deepEqual(users.map((user) => user.id), [1, 2, 3]);
  assert.match(urls[0], /\/users\?limit=50&offset=0$/);
});

test("failure text names a missing scope and prefers the platform user message", () => {
  const scope = toPortalError(403, {
    success: false,
    error: { code: "SCOPE_DENIED", message: "requires 'crm' scope" },
  });
  assert.match(failureText(scope), /crm/);

  const withMessage = toPortalError(403, {
    success: false,
    error: { code: "BITRIX_ACCESS_DENIED", message: "Access denied", userMessage: "Нет доступа к сделке" },
  });
  assert.equal(failureText(withMessage), "Нет доступа к сделке");

  const timeout = toPortalError(0, { success: false, error: { code: "TIMEOUT" } });
  assert.doesNotMatch(failureText(timeout), /ключ/i);
});
