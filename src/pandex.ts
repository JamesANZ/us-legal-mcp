// Pandex client for the current United States Code (OLRC) and the eCFR.
// https://docs.pandex.io/sources/us-legislation/
// https://docs.pandex.io/api/operations/search/
// https://docs.pandex.io/api/operations/get_document/
// https://docs.pandex.io/api/operations/get_citations/

import axios from "axios";

export const PANDEX_API_BASE = "https://api.pandex.io";
export const US_CODE_SOURCE = "us.uscode_olrc";
export const CFR_SOURCE = "us.ecfr";
export const LEGAL_TEXT_MAX_CHARS = 12000;
const REQUEST_TIMEOUT_MS = 20_000;
const SEARCH_EXCERPT_CHARS = 400;
const MAX_DOCUMENT_PAGES = 4;

export function missingPandexKeyMessage(): string {
  return "PANDEX_API_KEY is not set. Set PANDEX_API_KEY to a key from https://pandex.io/key (free tier: 50 requests per day).";
}

export function usCodePointInTimeMessage(): string {
  return "Only the current Office of the Law Revision Counsel (OLRC) release point of the United States Code is available. Pandex does not hold earlier USC release points, so an `at` date cannot be applied.";
}

export function cfrPointInTimeMessage(): string {
  return "Only the current eCFR text is available. Pandex does not hold earlier versions of the Code of Federal Regulations, so an `at` date cannot be applied.";
}

export interface UsCodeLocator {
  title: number;
  section: string;
  /** Pandex document id. 42 U.S.C. is `us.uscode_olrc:usc42`. */
  id: string;
  /** Pandex element id. 42 U.S.C. § 1983 is `art_1983`. */
  element: string;
}

export interface CfrLocator {
  title: number;
  part: string;
  /** Section number as written, for example `1026.1`. */
  section?: string;
  /** Pandex document id. 40 CFR Part 98 is `us.ecfr:40/98`. 12 CFR Part 1026 is `us.ecfr:12/1026`. */
  id: string;
  /** Pandex element id when a section was requested. 12 CFR 1026.1 is `art_1026.1`. */
  element?: string;
}

export function normalizeUsCodeSection(section: string): string {
  return section
    .trim()
    .replace(/^§+\s*/, "")
    .replace(/^section\s+/i, "")
    .replace(/^art_/i, "")
    .replace(/\s+/g, "");
}

export function usCodeLocator(
  title: number | string,
  section: string,
): UsCodeLocator | { error: string } {
  const titleNum =
    typeof title === "number" ? title : Number(String(title).trim());
  if (!Number.isInteger(titleNum) || titleNum <= 0) {
    return {
      error:
        "title must be a positive United States Code title number (for example 42).",
    };
  }
  const normalized = normalizeUsCodeSection(section);
  if (!normalized || !/^[0-9]+[A-Za-z0-9.-]*$/.test(normalized)) {
    return {
      error:
        'section must be a USC section identifier such as "1983" or "1983a".',
    };
  }
  return {
    title: titleNum,
    section: normalized,
    id: `${US_CODE_SOURCE}:usc${titleNum}`,
    element: `art_${normalized}`,
  };
}

/** Parse a citation such as "42 U.S.C. § 1983" into a Pandex document id and element id. */
export function parseUsCodeCitation(citation: string): UsCodeLocator | null {
  const match = citation
    .trim()
    .match(
      /(\d+)\s*U\.?\s*S\.?\s*C\.?\s*(?:§+|\bsection\b)?\s*([0-9]+[A-Za-z0-9.-]*)/i,
    );
  if (!match) return null;
  const locator = usCodeLocator(match[1], match[2]);
  if ("error" in locator) return null;
  return locator;
}

export function cfrLocator(
  title: number | string,
  part: number | string,
  section?: string,
): CfrLocator | { error: string } {
  const titleNum =
    typeof title === "number" ? title : Number(String(title).trim());
  if (!Number.isInteger(titleNum) || titleNum <= 0) {
    return {
      error: "title must be a positive CFR title number (for example 40).",
    };
  }
  const partStr = String(part)
    .trim()
    .replace(/^part\s+/i, "");
  if (!partStr || !/^[0-9]+[A-Za-z0-9.-]*$/.test(partStr)) {
    return { error: "part must be a CFR part number (for example 98)." };
  }
  let written: string | undefined;
  if (section !== undefined && String(section).trim() !== "") {
    written = String(section)
      .trim()
      .replace(/^§+\s*/, "")
      .replace(/^section\s+/i, "")
      .replace(/\s+/g, "");
    if (!written) {
      return {
        error: 'section must be a CFR section identifier such as "1026.1".',
      };
    }
  }
  return {
    title: titleNum,
    part: partStr,
    section: written,
    id: `${CFR_SOURCE}:${titleNum}/${partStr}`,
    // Live eCFR reads use art_{section}. "1026.1" is not an element id;
    // Pandex lists that section as art_1026.1.
    element: written
      ? /^(art_|p_|chp_)/i.test(written)
        ? written
        : `art_${written}`
      : undefined,
  };
}

interface PandexSearchHit {
  id?: string;
  element?: string;
  title?: string;
  title_full?: string;
  path?: string;
  text?: string;
  url?: string | null;
  date?: string | null;
  status?: string;
  in_force?: boolean;
}

interface PandexSearchResponse {
  hits?: PandexSearchHit[];
  note?: string | null;
  total?: number | null;
}

interface PandexDocElement {
  element?: string;
  label?: string;
  path?: string;
  text?: string;
}

interface PandexDocumentResponse {
  id?: string;
  title?: string;
  url?: string | null;
  date?: string | null;
  doc_type?: string;
  elements?: PandexDocElement[];
  next?: string | null;
  note?: string | null;
}

interface PandexCitationRow {
  id?: string | null;
  title?: string | null;
  date?: string | null;
  issuer?: string | null;
  quote?: string | null;
  relation?: string;
  target?: string | null;
  n?: number;
  to?: string[];
}

interface PandexCitationsResponse {
  id?: string;
  title?: string;
  element?: string | null;
  total?: number;
  note?: string | null;
  held?: PandexCitationRow[];
  not_held?: PandexCitationRow[];
}

class PandexHttpError extends Error {
  status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "PandexHttpError";
    this.status = status;
  }
}

function pandexKey(): string | undefined {
  const key = process.env.PANDEX_API_KEY?.trim();
  return key || undefined;
}

function scrubSecrets(text: string): string {
  const key = process.env.PANDEX_API_KEY;
  if (!key) return text;
  return text.split(key).join("[redacted]");
}

function formatPandexError(error: unknown): PandexHttpError {
  if (axios.isAxiosError(error)) {
    const status = error.response?.status;
    const data = error.response?.data;
    let apiError = "";
    if (
      data &&
      typeof data === "object" &&
      "error" in data &&
      typeof (data as { error?: unknown }).error === "string"
    ) {
      apiError = (data as { error: string }).error;
    } else if (typeof data === "string") {
      apiError = data.slice(0, 500);
    }
    if (error.code === "ECONNABORTED") {
      return new PandexHttpError(
        "Pandex request timed out after 20 seconds.",
        status,
      );
    }
    const detail = apiError || error.message || "Unknown error";
    const message = status
      ? `Pandex request failed (${status}): ${detail}`
      : `Pandex request failed: ${detail}`;
    return new PandexHttpError(scrubSecrets(message), status);
  }
  const message =
    error instanceof Error ? error.message : "Unknown Pandex error";
  return new PandexHttpError(scrubSecrets(message));
}

async function pandexPost<T>(
  path: string,
  body: Record<string, unknown>,
): Promise<T> {
  const key = pandexKey();
  if (!key) {
    throw new PandexHttpError(missingPandexKeyMessage());
  }
  try {
    const response = await axios.post<T>(
      `${PANDEX_API_BASE}${path}?format=json`,
      body,
      {
        timeout: REQUEST_TIMEOUT_MS,
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
      },
    );
    return response.data;
  } catch (error) {
    throw formatPandexError(error);
  }
}

function requireKey(): string | null {
  return pandexKey() ? null : missingPandexKeyMessage();
}

function hasPointInTime(at: unknown): boolean {
  if (at === undefined || at === null) return false;
  if (typeof at === "string" && at.trim() === "") return false;
  return true;
}

function clampLimit(value: unknown, fallback: number, max: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(Math.floor(n), max);
}

function shortExcerpt(
  text: string | undefined,
  max = SEARCH_EXCERPT_CHARS,
): string {
  const flat = (text || "").replace(/\s+/g, " ").trim();
  if (!flat) return "";
  if (flat.length <= max) return flat;
  return flat.substring(0, max) + "...";
}

function truncateLegalText(text: string): { text: string; truncated: boolean } {
  if (text.length <= LEGAL_TEXT_MAX_CHARS) {
    return { text, truncated: false };
  }
  return {
    text: text.substring(0, LEGAL_TEXT_MAX_CHARS) + "\n\n...[truncated]",
    truncated: true,
  };
}

function formatUsCodeLabel(
  id: string | undefined,
  element: string | undefined,
): string {
  const titleMatch = id?.match(/^us\.uscode_olrc:usc(\d+)$/);
  if (!titleMatch) return "";
  const section = (element || "").replace(/^art_/, "");
  if (!section) return `${titleMatch[1]} U.S.C.`;
  return `${titleMatch[1]} U.S.C. § ${section}`;
}

function formatCfrLabel(
  id: string | undefined,
  element: string | undefined,
): string {
  const match = id?.match(/^us\.ecfr:(\d+)\/([^/#]+)$/);
  if (!match) return "";
  const section = (element || "").replace(/^art_/, "").replace(/^§/, "");
  if (section && !/^p_/i.test(element || "")) {
    return `${match[1]} CFR § ${section}`;
  }
  return `${match[1]} CFR Part ${match[2]}`;
}

function formatSearchResults(
  heading: string,
  query: string,
  response: PandexSearchResponse,
  labelFor: (hit: PandexSearchHit) => string,
): string {
  const hits = Array.isArray(response.hits) ? response.hits : [];
  if (hits.length === 0) {
    const note = response.note ? `\n\n${response.note}` : "";
    return `**${heading} for "${query}"**\n\nNo results found.${note}`;
  }
  const blocks = hits.map((hit, index) => {
    const lines: string[] = [];
    const title = hit.title || hit.title_full || "Untitled";
    lines.push(`${index + 1}. **${title}**`);
    const label = hit.path || labelFor(hit);
    if (label) lines.push(`   ${label}`);
    if (hit.status && hit.status !== "in_force") {
      lines.push(`   Status: ${hit.status}`);
    }
    const excerpt = shortExcerpt(hit.text);
    if (excerpt) lines.push(`   ${excerpt}`);
    if (hit.id) lines.push(`   Document id: ${hit.id}`);
    if (hit.element) lines.push(`   Element id: ${hit.element}`);
    if (hit.url) lines.push(`   ${hit.url}`);
    return lines.join("\n");
  });
  const note = response.note ? `\n\n${response.note}` : "";
  return `**${heading} for "${query}"**\n\nFound ${hits.length} result(s)\n\n${blocks.join("\n\n")}${note}`;
}

function elementsToText(elements: PandexDocElement[]): string {
  return elements
    .map((element) => {
      const body = (element.text || "").trim();
      const heading = (element.label || "").trim();
      if (heading && body) return `### ${heading}\n\n${body}`;
      return body || heading;
    })
    .filter((part) => part.length > 0)
    .join("\n\n");
}

async function readDocument(
  id: string,
  elementCandidates: string[],
): Promise<
  | {
      doc: PandexDocumentResponse;
      text: string;
      truncated: boolean;
      element?: string;
    }
  | { error: string }
> {
  const candidates = elementCandidates.filter((value, index, all) => {
    return value.trim() !== "" && all.indexOf(value) === index;
  });
  const attempts = candidates.length > 0 ? candidates : [""];
  let lastError: PandexHttpError | null = null;
  let chosen = attempts[0];

  const fetchPage = async (
    element: string | undefined,
    from?: string,
  ): Promise<PandexDocumentResponse> => {
    const body: Record<string, unknown> = {
      id,
      cases: false,
      max_tokens: 8000,
    };
    if (from) body.from = from;
    else if (element) body.element = element;
    return pandexPost<PandexDocumentResponse>("/v1/document", body);
  };

  let first: PandexDocumentResponse | null = null;
  for (const candidate of attempts) {
    try {
      first = await fetchPage(candidate || undefined);
      chosen = candidate;
      lastError = null;
      break;
    } catch (error) {
      const httpError =
        error instanceof PandexHttpError ? error : formatPandexError(error);
      lastError = httpError;
      // 404 is not counted against the free-tier quota. Try the other
      // documented element form (written number, then art_* id).
      if (httpError.status !== 404) break;
    }
  }
  if (!first) {
    return { error: lastError?.message || "Pandex document request failed." };
  }

  const chunks: string[] = [elementsToText(first.elements || [])];
  const seen = new Set<string>();
  let next = first.next || null;
  let doc = first;
  for (let page = 1; page < MAX_DOCUMENT_PAGES && next; page++) {
    if (chunks.join("\n\n").length >= LEGAL_TEXT_MAX_CHARS) break;
    if (seen.has(next)) break;
    seen.add(next);
    try {
      doc = await fetchPage(undefined, next);
    } catch (error) {
      const httpError =
        error instanceof PandexHttpError ? error : formatPandexError(error);
      chunks.push(`\n\n_Stopped reading early: ${httpError.message}_`);
      break;
    }
    const chunk = elementsToText(doc.elements || []);
    if (chunk) chunks.push(chunk);
    next = doc.next || null;
  }

  const combined = chunks.join("\n\n").trim();
  const limited = truncateLegalText(combined);
  const stoppedEarly =
    Boolean(next) && chunks.join("\n\n").length >= LEGAL_TEXT_MAX_CHARS;
  const elementId =
    first.elements?.find((element) => element.element)?.element ||
    chosen ||
    undefined;
  return {
    doc: first,
    text: limited.text,
    truncated:
      limited.truncated ||
      stoppedEarly ||
      Boolean(next && pageLimitHit(seen, next)),
    element: elementId,
  };
}

function pageLimitHit(seen: Set<string>, next: string | null): boolean {
  return Boolean(next) && seen.size >= MAX_DOCUMENT_PAGES - 1;
}

function renderDocumentText(
  lines: string[],
  text: string,
  truncated: boolean,
  note?: string | null,
): string {
  if (!text) {
    lines.push("\n_Pandex returned the document but no section text._");
  } else if (truncated) {
    lines.push(`\n## Text (truncated to ${LEGAL_TEXT_MAX_CHARS} chars)\n`);
    lines.push(text);
    lines.push("\n_Text was truncated to 12000 characters._");
  } else {
    lines.push("\n## Text\n");
    lines.push(text);
  }
  if (note) lines.push(`\n${note}`);
  return lines.join("\n");
}

export async function searchUsCode(
  query: unknown,
  limit?: unknown,
): Promise<string> {
  const missing = requireKey();
  if (missing) return missing;
  const q = typeof query === "string" ? query.trim() : "";
  if (!q) return "Required argument: query";
  const capped = clampLimit(limit, 5, 10);
  try {
    const response = await pandexPost<PandexSearchResponse>("/v1/search", {
      query: q,
      source: US_CODE_SOURCE,
      limit: capped,
    });
    return formatSearchResults(
      "United States Code search",
      q,
      response,
      (hit) => formatUsCodeLabel(hit.id, hit.element),
    );
  } catch (error) {
    const httpError =
      error instanceof PandexHttpError ? error : formatPandexError(error);
    return `**Error searching the United States Code:** ${httpError.message}`;
  }
}

export async function getUsCodeSection(args: {
  title?: unknown;
  section?: unknown;
  at?: unknown;
}): Promise<string> {
  const missing = requireKey();
  if (missing) return missing;
  if (hasPointInTime(args?.at)) return usCodePointInTimeMessage();
  if (
    args?.title === undefined ||
    args?.section === undefined ||
    args?.section === ""
  ) {
    return 'Required arguments: title (for example 42) and section (for example "1983" or "1983a").';
  }
  const locator = usCodeLocator(
    args.title as number | string,
    String(args.section),
  );
  if ("error" in locator) return locator.error;

  // The US Code example posts the section number as written ("1983").
  // The element id in that response is "art_1983". Try the written number
  // first, then the element id. A 404 is not charged against the daily limit.
  const read = await readDocument(locator.id, [
    locator.section,
    locator.element,
  ]);
  if ("error" in read) {
    return `Could not resolve ${locator.title} U.S.C. § ${locator.section} (document ${locator.id}). ${read.error}`;
  }
  const elementId = read.element || locator.element;
  const lines: string[] = [];
  lines.push(`# ${locator.title} U.S.C. § ${locator.section}`);
  if (read.doc.title) lines.push(`**Title:** ${read.doc.title}`);
  lines.push(
    "**Version:** current OLRC release point (earlier release points are not available)",
  );
  if (read.doc.date) lines.push(`**Current text date:** ${read.doc.date}`);
  lines.push(`**Document id:** ${read.doc.id || locator.id}`);
  lines.push(`**Element id:** ${elementId}`);
  if (read.doc.url) lines.push(`**Source:** ${read.doc.url}`);
  return renderDocumentText(lines, read.text, read.truncated, read.doc.note);
}

export async function searchCfr(
  query: unknown,
  limit?: unknown,
): Promise<string> {
  const missing = requireKey();
  if (missing) return missing;
  const q = typeof query === "string" ? query.trim() : "";
  if (!q) return "Required argument: query";
  const capped = clampLimit(limit, 5, 10);
  try {
    const response = await pandexPost<PandexSearchResponse>("/v1/search", {
      query: q,
      source: CFR_SOURCE,
      limit: capped,
    });
    return formatSearchResults(
      "Code of Federal Regulations search",
      q,
      response,
      (hit) => formatCfrLabel(hit.id, hit.element),
    );
  } catch (error) {
    const httpError =
      error instanceof PandexHttpError ? error : formatPandexError(error);
    return `**Error searching the Code of Federal Regulations:** ${httpError.message}`;
  }
}

export async function getCfrText(args: {
  title?: unknown;
  part?: unknown;
  section?: unknown;
  at?: unknown;
}): Promise<string> {
  const missing = requireKey();
  if (missing) return missing;
  if (hasPointInTime(args?.at)) return cfrPointInTimeMessage();
  if (
    args?.title === undefined ||
    args?.part === undefined ||
    args?.part === ""
  ) {
    return "Required arguments: title (for example 40) and part (for example 98). section is optional.";
  }
  const locator = cfrLocator(
    args.title as number | string,
    args.part as number | string,
    args.section !== undefined ? String(args.section) : undefined,
  );
  if ("error" in locator) return locator.error;

  const candidates = [locator.element, locator.section].filter(
    (value): value is string => Boolean(value),
  );
  const read = await readDocument(locator.id, candidates);
  if ("error" in read) {
    const target = locator.section
      ? `${locator.title} CFR § ${locator.section}`
      : `${locator.title} CFR Part ${locator.part}`;
    return `Could not resolve ${target} (document ${locator.id}). ${read.error}`;
  }

  const heading = locator.section
    ? `# ${locator.title} CFR § ${locator.section}`
    : `# ${locator.title} CFR Part ${locator.part}`;
  const lines: string[] = [heading];
  if (read.doc.title) lines.push(`**Title:** ${read.doc.title}`);
  lines.push("**Version:** current eCFR (historical text is not available)");
  if (read.doc.date) lines.push(`**Current text date:** ${read.doc.date}`);
  lines.push(`**Document id:** ${read.doc.id || locator.id}`);
  if (locator.element || read.element) {
    lines.push(`**Element id:** ${read.element || locator.element}`);
  }
  if (read.doc.url) lines.push(`**Source:** ${read.doc.url}`);
  return renderDocumentText(lines, read.text, read.truncated, read.doc.note);
}

function formatCitationRows(
  rows: PandexCitationRow[],
  startIndex: number,
): string {
  return rows
    .map((row, index) => {
      const lines: string[] = [];
      const title = row.title || row.target || row.id || "Untitled citation";
      lines.push(`${startIndex + index}. **${title}**`);
      const meta: string[] = [];
      if (row.relation) meta.push(row.relation);
      if (row.date) meta.push(row.date);
      if (row.issuer) meta.push(row.issuer);
      if (meta.length) lines.push(`   ${meta.join(" | ")}`);
      if (row.id) lines.push(`   Document id: ${row.id}`);
      if (row.target) lines.push(`   Target: ${row.target}`);
      const quote = shortExcerpt(row.quote || undefined, 500);
      if (quote) lines.push(`   ${quote}`);
      return lines.join("\n");
    })
    .join("\n\n");
}

export async function getUsCodeCitations(args: {
  title?: unknown;
  section?: unknown;
  limit?: unknown;
}): Promise<string> {
  const missing = requireKey();
  if (missing) return missing;
  if (
    args?.title === undefined ||
    args?.section === undefined ||
    args?.section === ""
  ) {
    return 'Required arguments: title (for example 42) and section (for example "1983").';
  }
  const locator = usCodeLocator(
    args.title as number | string,
    String(args.section),
  );
  if ("error" in locator) return locator.error;
  const capped = clampLimit(args.limit, 10, 20);

  const requestCitations = (element: string) =>
    pandexPost<PandexCitationsResponse>("/v1/citations", {
      id: locator.id,
      element,
      limit: capped,
      direction: "in",
      order: "leading",
    });

  let response: PandexCitationsResponse;
  try {
    response = await requestCitations(locator.section);
  } catch (error) {
    const httpError =
      error instanceof PandexHttpError ? error : formatPandexError(error);
    if (httpError.status === 404 && locator.section !== locator.element) {
      try {
        response = await requestCitations(locator.element);
      } catch (retryError) {
        const retry =
          retryError instanceof PandexHttpError
            ? retryError
            : formatPandexError(retryError);
        return `Could not resolve ${locator.title} U.S.C. § ${locator.section} (document ${locator.id}, element ${locator.element}). ${retry.message}`;
      }
    } else if (httpError.status === 404) {
      return `Could not resolve ${locator.title} U.S.C. § ${locator.section} (document ${locator.id}, element ${locator.element}). ${httpError.message}`;
    } else {
      return `**Error looking up citations for ${locator.title} U.S.C. § ${locator.section}:** ${httpError.message}`;
    }
  }

  const held = Array.isArray(response.held) ? response.held : [];
  const notHeld = Array.isArray(response.not_held) ? response.not_held : [];
  const elementId = response.element || locator.element;
  const header = `# Citations of ${locator.title} U.S.C. § ${locator.section}\n\n**Document id:** ${response.id || locator.id}\n**Element id:** ${elementId}\n**Order:** leading first`;
  if (held.length === 0 && notHeld.length === 0) {
    const note = response.note ? `\n\n${response.note}` : "";
    return `${header}\n\nNo citations were returned for this section. Pandex did not list any document that cites it.${note}`;
  }
  const parts: string[] = [header];
  if (typeof response.total === "number") {
    parts.push(`**Total:** ${response.total}`);
  }
  if (held.length) {
    parts.push(`## Held by Pandex\n\n${formatCitationRows(held, 1)}`);
  }
  if (notHeld.length) {
    parts.push(
      `## Cited as written (not held)\n\n${formatCitationRows(notHeld, held.length + 1)}`,
    );
  }
  if (response.note) parts.push(response.note);
  return parts.join("\n\n");
}
