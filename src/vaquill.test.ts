import assert from "node:assert/strict";
import {
  clampLimit,
  getOpinion,
  getStatuteSection,
  handleVaquillTool,
  isVaquillEnabled,
  searchCases,
  searchStatutes,
  vaquillToolDefinitions,
  type VaquillHttp,
} from "./vaquill.js";

// Default off: no key means no tools and no calls.
delete process.env.VAQUILL_API_KEY;
assert.equal(isVaquillEnabled(), false);
assert.deepEqual(vaquillToolDefinitions(), []);
assert.equal(await handleVaquillTool("search_congress_bills", {}), null);
assert.match(
  (await handleVaquillTool("vaquill_search_statutes", { query: "x" })) ?? "",
  /disabled/,
);

process.env.VAQUILL_API_KEY = "test-key";
assert.equal(isVaquillEnabled(), true);
assert.equal(vaquillToolDefinitions().length, 4);

assert.equal(clampLimit(undefined), 10);
assert.equal(clampLimit(0), 1);
assert.equal(clampLimit(999), 25);

const calls: { method: string; url: string; body?: any; config?: any }[] = [];
const mock: VaquillHttp = {
  async post(url, body, config) {
    calls.push({ method: "POST", url, body, config });
    if (url.endsWith("/statutes/search")) {
      return {
        data: {
          results: [
            {
              actId: "act-1",
              citation: "N.Y. Gen. Bus. Law 899-aa",
              sectionTitle: "Breach notification",
              excerpt: "Any person or business which owns data...",
              sourceUrl: "https://example.test/src",
            },
          ],
        },
      };
    }
    return {
      data: {
        results: [
          {
            citation: "410 U.S. 113",
            title: "Roe v. Wade",
            passages: [{ opinionId: 42, text: "A passage." }],
            url: "https://example.test/case",
          },
        ],
      },
    };
  },
  async get(url, config) {
    calls.push({ method: "GET", url, config });
    if (url.includes("/statutes/section/")) {
      return { data: { plain: "Section text." } };
    }
    return { data: { body: "Opinion text." } };
  },
};

const statutes = await searchStatutes("breach", 3, mock);
assert.match(statutes, /N\.Y\. Gen\. Bus\. Law 899-aa - Breach notification/);
assert.match(statutes, /act-1/);
assert.equal(calls[0].url, "https://api.vaquill.ai/api/v1/us/statutes/search");
assert.deepEqual(calls[0].body, {
  query: "breach",
  limit: 3,
  excerptChars: 400,
});
assert.equal(calls[0].config.headers.Authorization, "Bearer test-key");

assert.match(await getStatuteSection("act/1", mock), /Section text\./);
assert.equal(
  calls[1].url,
  "https://api.vaquill.ai/api/v1/us/statutes/section/act%2F1/body",
);

const cases = await searchCases("abortion", undefined, mock);
assert.match(cases, /Roe v\. Wade/);
assert.match(cases, /Opinion ID: 42/);
assert.equal(calls[2].body.passages, true);
assert.equal(calls[2].body.limit, 10);

assert.match(await getOpinion("42", mock), /Opinion text\./);
assert.equal(calls[3].url, "https://api.vaquill.ai/api/v1/us/opinions/42");

// Empty results and HTTP errors are reported, not thrown.
const empty: VaquillHttp = {
  post: async () => ({ data: { results: [] } }),
  get: async () => ({ data: {} }),
};
assert.match(await searchStatutes("zzz", 5, empty), /No results found/);
assert.match(await getOpinion("1", empty), /No text returned/);
const failing: VaquillHttp = {
  post: async () => {
    throw { response: { status: 401 } };
  },
  get: async () => {
    throw new Error("boom");
  },
};
assert.match(
  (await handleVaquillTool("vaquill_search_cases", { query: "q" }, failing)) ??
    "",
  /HTTP 401/,
);
assert.match(
  (await handleVaquillTool("vaquill_get_opinion", { opinionId: "1" }, failing)) ??
    "",
  /boom/,
);

console.log("vaquill tests passed");
