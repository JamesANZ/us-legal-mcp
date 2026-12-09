// Optional Vaquill AI source for US statutes, regulations and case law.
//
// Active only when VAQUILL_API_KEY is set. Without a key the tools below are
// not listed and the server behaves exactly as before. Nothing here touches
// the network at import time.

import axios from "axios";

export const DEFAULT_VAQUILL_BASE_URL = "https://api.vaquill.ai";

const REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 25;
const EXCERPT_CHARS = 400;
const BODY_LIMIT = 20_000;

// Minimal HTTP surface so tests can inject a mock instead of axios.
export interface VaquillHttp {
  get(url: string, config?: any): Promise<{ data: any }>;
  post(url: string, body?: any, config?: any): Promise<{ data: any }>;
}

export function getVaquillApiKey(): string | undefined {
  return process.env.VAQUILL_API_KEY?.trim() || undefined;
}

export function isVaquillEnabled(): boolean {
  return Boolean(getVaquillApiKey());
}

export function getVaquillBaseUrl(): string {
  return (
    process.env.VAQUILL_BASE_URL?.trim() || DEFAULT_VAQUILL_BASE_URL
  ).replace(/\/+$/, "");
}

export function clampLimit(limit: number | undefined): number {
  if (typeof limit !== "number" || !Number.isFinite(limit)) {
    return DEFAULT_LIMIT;
  }
  return Math.min(MAX_LIMIT, Math.max(1, Math.floor(limit)));
}

function truncate(text: string, max: number): string {
  const t = (text || "").trim();
  return t.length <= max ? t : `${t.slice(0, Math.max(0, max - 1))}…`;
}

function requestConfig() {
  return {
    headers: { Authorization: `Bearer ${getVaquillApiKey()}` },
    timeout: REQUEST_TIMEOUT_MS,
  };
}

function resultsOf(data: any): any[] {
  return Array.isArray(data?.results) ? data.results : [];
}

export async function searchStatutes(
  query: string,
  limit?: number,
  http: VaquillHttp = axios,
): Promise<string> {
  const { data } = await http.post(
    `${getVaquillBaseUrl()}/api/v1/us/statutes/search`,
    { query, limit: clampLimit(limit), excerptChars: EXCERPT_CHARS },
    requestConfig(),
  );
  const results = resultsOf(data);
  if (results.length === 0) {
    return `**Vaquill AI statutes and regulations search for "${query}"**\n\nNo results found.`;
  }
  return (
    `**Vaquill AI statutes and regulations search for "${query}"**\n\nFound ${results.length} result(s)\n\n` +
    results
      .map((r, i) => {
        const title = [r.citation, r.sectionTitle || r.title]
          .filter(Boolean)
          .join(" - ");
        const link = r.sourceUrl || r.htmlUrl;
        return (
          `${i + 1}. **${title || "Untitled"}**\n` +
          (r.actId ? `   Act ID: ${r.actId} (use with vaquill_get_statute_section)\n` : "") +
          (r.excerpt ? `   ${truncate(r.excerpt, EXCERPT_CHARS)}\n` : "") +
          (link ? `   ${link}\n` : "")
        );
      })
      .join("\n")
  );
}

export async function getStatuteSection(
  actId: string,
  http: VaquillHttp = axios,
): Promise<string> {
  const { data } = await http.get(
    `${getVaquillBaseUrl()}/api/v1/us/statutes/section/${encodeURIComponent(actId)}/body`,
    requestConfig(),
  );
  // The body field name is not pinned down here, so accept either.
  const body = data?.plain ?? data?.content;
  if (typeof body !== "string" || !body.trim()) {
    return `**Vaquill AI statute section ${actId}**\n\nNo text returned.`;
  }
  return `**Vaquill AI statute section ${actId}**\n\n${truncate(body, BODY_LIMIT)}`;
}

export async function searchCases(
  query: string,
  limit?: number,
  http: VaquillHttp = axios,
): Promise<string> {
  const { data } = await http.post(
    `${getVaquillBaseUrl()}/api/v1/us/cases/search`,
    { query, limit: clampLimit(limit), passages: true },
    requestConfig(),
  );
  const results = resultsOf(data);
  if (results.length === 0) {
    return `**Vaquill AI case law search for "${query}"**\n\nNo results found.`;
  }
  return (
    `**Vaquill AI case law search for "${query}"**\n\nFound ${results.length} result(s)\n\n` +
    results
      .map((r, i) => {
        const passages: any[] = Array.isArray(r.passages) ? r.passages : [];
        const first = passages[0];
        return (
          `${i + 1}. **${r.title || "Untitled"}**${r.citation ? ` (${r.citation})` : ""}\n` +
          (first?.opinionId
            ? `   Opinion ID: ${first.opinionId} (use with vaquill_get_opinion)\n`
            : "") +
          (first?.text ? `   ${truncate(first.text, EXCERPT_CHARS)}\n` : "") +
          (r.url ? `   ${r.url}\n` : "")
        );
      })
      .join("\n")
  );
}

export async function getOpinion(
  opinionId: string,
  http: VaquillHttp = axios,
): Promise<string> {
  const { data } = await http.get(
    `${getVaquillBaseUrl()}/api/v1/us/opinions/${encodeURIComponent(opinionId)}`,
    requestConfig(),
  );
  const body = data?.body;
  if (typeof body !== "string" || !body.trim()) {
    return `**Vaquill AI opinion ${opinionId}**\n\nNo text returned.`;
  }
  return `**Vaquill AI opinion ${opinionId}**\n\n${truncate(body, BODY_LIMIT)}`;
}

export function vaquillErrorText(tool: string, error: any): string {
  const status = error?.response?.status;
  const detail = status
    ? `HTTP ${status}`
    : error?.message || "Unknown error";
  return `**Error calling ${tool}:** ${detail}\n\nCheck that VAQUILL_API_KEY is valid and the Vaquill AI API is reachable.`;
}

// Tool definitions for ListTools. Empty unless a key is configured.
export function vaquillToolDefinitions(): any[] {
  if (!isVaquillEnabled()) return [];
  const limit = {
    type: "number",
    description: `Number of results to return (max ${MAX_LIMIT})`,
    minimum: 1,
    maximum: MAX_LIMIT,
    default: DEFAULT_LIMIT,
  };
  return [
    {
      name: "vaquill_search_statutes",
      description:
        "Search US statutes and regulations via Vaquill AI. Returns citations, excerpts, source links and an Act ID for vaquill_get_statute_section.",
      inputSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Search query (e.g., 'data breach notification')",
          },
          limit,
        },
        required: ["query"],
      },
    },
    {
      name: "vaquill_get_statute_section",
      description:
        "Get the text of a statute or regulation section by Act ID, as returned by vaquill_search_statutes.",
      inputSchema: {
        type: "object",
        properties: {
          actId: { type: "string", description: "Act ID from a search result" },
        },
        required: ["actId"],
      },
    },
    {
      name: "vaquill_search_cases",
      description:
        "Search US court opinions via Vaquill AI. Returns citations, matching passages and an Opinion ID for vaquill_get_opinion.",
      inputSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Search query (e.g., 'qualified immunity excessive force')",
          },
          limit,
        },
        required: ["query"],
      },
    },
    {
      name: "vaquill_get_opinion",
      description:
        "Get the text of a court opinion by Opinion ID, as returned by vaquill_search_cases.",
      inputSchema: {
        type: "object",
        properties: {
          opinionId: {
            type: "string",
            description: "Opinion ID from a search result",
          },
        },
        required: ["opinionId"],
      },
    },
  ];
}

export const VAQUILL_TOOL_NAMES = [
  "vaquill_search_statutes",
  "vaquill_get_statute_section",
  "vaquill_search_cases",
  "vaquill_get_opinion",
];

// Dispatch a Vaquill tool call. Returns null when the name is not a Vaquill tool.
export async function handleVaquillTool(
  name: string,
  args: any,
  http: VaquillHttp = axios,
): Promise<string | null> {
  if (!VAQUILL_TOOL_NAMES.includes(name)) return null;
  if (!isVaquillEnabled()) {
    return "Vaquill AI tools are disabled. Set VAQUILL_API_KEY in the MCP server env to enable them.";
  }
  try {
    switch (name) {
      case "vaquill_search_statutes":
        return await searchStatutes(args.query, args.limit, http);
      case "vaquill_get_statute_section":
        return await getStatuteSection(String(args.actId), http);
      case "vaquill_search_cases":
        return await searchCases(args.query, args.limit, http);
      default:
        return await getOpinion(String(args.opinionId), http);
    }
  } catch (error: any) {
    return vaquillErrorText(name, error);
  }
}
