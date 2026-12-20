import test from "node:test";
import assert from "node:assert/strict";

import { getConfig, normalizePortalDomain } from "../src/env.js";

test("portal domain is normalized to a bare host", () => {
  assert.equal(normalizePortalDomain("https://b24.example.ru/"), "b24.example.ru");
  assert.equal(normalizePortalDomain("b24.example.ru/"), "b24.example.ru");
  assert.equal(normalizePortalDomain("https://b24.example.ru:8443/path"), "b24.example.ru:8443");
});

test("invalid portal domain strings are rejected, not guessed", () => {
  assert.equal(normalizePortalDomain(""), "");
  assert.equal(normalizePortalDomain("https://"), "");
  assert.equal(normalizePortalDomain("javascript:alert(1)"), "");
  assert.equal(normalizePortalDomain("b24 example"), "");
});

test("config reports the key as present only with both key and base URL", () => {
  const full = getConfig({
    BITRIX_API_KEY: "key",
    BITRIX_API_BASE_URL: "https://proxy.example/v1/",
    BITRIX_PORTAL_DOMAIN: "https://b24.example/",
    PORT: "3333",
    PORTAL_TIMEOUT_MS: "120000",
  });
  assert.equal(full.keyPresent, true);
  assert.equal(full.baseUrl, "https://proxy.example/v1");
  assert.equal(full.portalDomain, "b24.example");
  assert.equal(full.port, 3333);
  assert.equal(full.portalTimeoutMs, 120000);

  assert.equal(getConfig({ BITRIX_API_KEY: "key" }).keyPresent, false);
  assert.equal(getConfig({ BITRIX_API_BASE_URL: "https://proxy.example/v1" }).keyPresent, false);
});
