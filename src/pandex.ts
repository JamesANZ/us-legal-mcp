// Pandex client for the current United States Code (OLRC) and the eCFR.
// https://docs.pandex.io/sources/us-legislation/
// https://docs.pandex.io/api/operations/search/
// https://docs.pandex.io/api/operations/get_document/
// https://docs.pandex.io/api/operations/get_citations/

import axios from "axios";
import {
  FederalRegisterAPI,
  type FederalRegisterPageDocument,
} from "./us-legal-apis.js";

export const PANDEX_API_BASE = "https://api.pandex.io";
export const US_CODE_SOURCE = "us.uscode_olrc";
export const CFR_SOURCE = "us.ecfr";
export const FEDERAL_REGISTER_SOURCE = "us.federalregister";
/** Whole-part reads stay at this cap. */
export const LEGAL_TEXT_MAX_CHARS = 12000;
/** Section reads follow pages until this many characters. */
export const SECTION_TEXT_MAX_CHARS = 40000;
/** Each appended Federal Register amendment is capped here. */
export const AMENDMENT_TEXT_MAX_CHARS = 8000;
/** Regulatory text extracted from an amendment, after the preamble. */
export const PART_RULE_MAX_CHARS = 40000;
const REQUEST_TIMEOUT_MS = 20_000;
const SEARCH_EXCERPT_CHARS = 400;
const MAX_DOCUMENT_PAGES = 4;
const SECTION_MAX_PAGES = 6;
const SEARCH_FETCH_LIMIT = 10;
const MAX_AMENDMENT_DOCUMENTS = 3;
const MAX_CITATION_REQUESTS = 3;
const SEARCH_STOPWORDS = new Set([
  "a",
  "an",
  "the",
  "of",
  "for",
  "and",
  "or",
  "in",
  "to",
  "on",
  "by",
]);
const FROM_TOKEN = /^[A-Za-z0-9_.:-]{1,80}$/;
const AMENDMENT_LINK =
  /Link to an amendment published at (\d+) FR (\d+), ([A-Za-z]+\.?\s+\d{1,2},\s+\d{4})/g;

const federalRegisterApi = new FederalRegisterAPI();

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
  in_force_from?: string | null;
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
  offset?: number;
  next_offset?: number | null;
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

function truncateLegalText(
  text: string,
  maxChars: number,
): { text: string; truncated: boolean } {
  if (text.length <= maxChars) {
    return { text, truncated: false };
  }
  return {
    text: text.substring(0, maxChars) + "\n\n...[truncated]",
    truncated: true,
  };
}

export interface RankableHit {
  title?: string;
  title_full?: string;
  path?: string;
  text?: string;
  element?: string;
}

/** Query words with stopwords removed, in first-seen order. */
export function queryTokens(query: string): string[] {
  const raw = query.toLowerCase().match(/[a-z0-9]+/g) || [];
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const token of raw) {
    if (SEARCH_STOPWORDS.has(token) || seen.has(token)) continue;
    seen.add(token);
    tokens.push(token);
  }
  return tokens;
}

function queryAsksAboutNotes(query: string): boolean {
  return /\b(amendments?|notes?|editorial)\b/i.test(query);
}

function isAmendmentOrEditorialNote(titlePath: string): boolean {
  return /\b(amendment|amendatory|editorial)\s+notes?\b/i.test(titlePath);
}

/** OLRC amendment notes are elements such as `txt_u51`, not a section. */
function isCodifiedNoteElement(element: string | undefined): boolean {
  return /^txt_/i.test(element || "");
}

function tokenPattern(token: string): RegExp {
  return new RegExp(`\\b${token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i");
}

/**
 * Score one search hit. Title and path matches outweigh excerpt-only matches.
 * A token that appears in fewer hits counts more. Amendment notes and editorial
 * notes are demoted unless the query asks about them.
 * Returns 0 when the query has no lexical signal.
 */
export function scoreSearchHit(
  query: string,
  hit: RankableHit,
  documentFrequency?: Map<string, number>,
): number {
  const tokens = queryTokens(query);
  if (tokens.length === 0) return 0;
  const titlePath =
    `${hit.title || ""} ${hit.title_full || ""} ${hit.path || ""}`.toLowerCase();
  const excerpt = (hit.text || "").toLowerCase();
  let score = 0;
  for (const token of tokens) {
    const pattern = tokenPattern(token);
    const rarity = documentFrequency?.get(token) || 1;
    if (pattern.test(titlePath)) score += 10 / rarity;
    else if (pattern.test(excerpt)) score += 2 / rarity;
  }
  if (
    !queryAsksAboutNotes(query) &&
    (isAmendmentOrEditorialNote(titlePath) ||
      isCodifiedNoteElement(hit.element))
  ) {
    score -= 100;
  }
  return score;
}

/** Stable re-rank. Equal scores keep the original order. Low scores are kept when fewer hits than `limit` were returned. */
export function rankSearchHits<T extends RankableHit>(
  query: string,
  hits: T[],
  limit: number,
): T[] {
  const tokens = queryTokens(query);
  const documentFrequency = new Map<string, number>();
  for (const token of tokens) {
    const pattern = tokenPattern(token);
    let count = 0;
    for (const hit of hits) {
      const hay =
        `${hit.title || ""} ${hit.title_full || ""} ${hit.path || ""} ${hit.text || ""}`.toLowerCase();
      if (pattern.test(hay)) count += 1;
    }
    documentFrequency.set(token, Math.max(count, 1));
  }
  const ranked = hits
    .map((hit, index) => ({
      hit,
      index,
      score: scoreSearchHit(query, hit, documentFrequency),
    }))
    .sort((a, b) => b.score - a.score || a.index - b.index);
  const capped = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;
  return ranked.slice(0, Math.min(capped, ranked.length)).map((row) => row.hit);
}

const FR_MONTHS: Record<string, string> = {
  jan: "01",
  january: "01",
  feb: "02",
  february: "02",
  mar: "03",
  march: "03",
  apr: "04",
  april: "04",
  may: "05",
  jun: "06",
  june: "06",
  jul: "07",
  july: "07",
  aug: "08",
  august: "08",
  sep: "09",
  sept: "09",
  september: "09",
  oct: "10",
  october: "10",
  nov: "11",
  november: "11",
  dec: "12",
  december: "12",
};

export function parseFrPublicationDate(raw: string): string | null {
  const match = raw.trim().match(/^([A-Za-z]+)\.?\s+(\d{1,2}),\s+(\d{4})$/);
  if (!match) return null;
  const month = FR_MONTHS[match[1].toLowerCase()];
  const day = Number(match[2]);
  const year = Number(match[3]);
  if (!month || day < 1 || day > 31 || year < 1900) return null;
  return `${year}-${month}-${String(day).padStart(2, "0")}`;
}

export interface AmendmentLink {
  volume: number;
  page: number;
  citation: string;
  published: string;
  publishedIso: string | null;
  raw: string;
}

/** Unique "Link to an amendment published at N FR P" lines, at most 3. */
export function parseAmendmentLinks(text: string): AmendmentLink[] {
  const seen = new Set<string>();
  const links: AmendmentLink[] = [];
  for (const match of text.matchAll(AMENDMENT_LINK)) {
    const volume = Number(match[1]);
    const page = Number(match[2]);
    const key = `${volume}:${page}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (links.length >= MAX_AMENDMENT_DOCUMENTS) break;
    const published = match[3].replace(/\s+/g, " ").trim();
    links.push({
      volume,
      page,
      citation: `${volume} FR ${page}`,
      published,
      publishedIso: parseFrPublicationDate(published),
      raw: match[0],
    });
  }
  return links;
}

export function calendarToday(now = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** A future `at` date composes published amendments. A past date cannot be read. */
export function resolveCfrAsOf(
  at: unknown,
  today = calendarToday(),
): { future?: string } | { message: string } {
  if (!hasPointInTime(at)) return {};
  const raw = String(at).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return {
      message:
        "at must be a calendar date in the form YYYY-MM-DD, for example 2027-01-18.",
    };
  }
  const [year, month, day] = raw.split("-").map(Number);
  const parsed = new Date(year, month - 1, day);
  if (
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== day
  ) {
    return {
      message: "at must be a real calendar date in the form YYYY-MM-DD.",
    };
  }
  if (raw < today) return { message: cfrPointInTimeMessage() };
  if (raw === today) return {};
  return { future: raw };
}

export function normalizeCfrSectionId(section: string): string {
  return section
    .trim()
    .replace(/^§+\s*/, "")
    .replace(/^section\s+/i, "")
    .replace(/^sec\.\s*/i, "")
    .replace(/\s+/g, "");
}

function partHeadingPattern(part: string): RegExp {
  const escaped = part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    String.raw`(^|\n)[ \t]*PART\s+${escaped}\s*(?:--|—|–|-)\s*([^\n]+)`,
    "gi",
  );
}

/** Last full restatement of a CFR part, skipping redesignation headings. */
export function extractPartRuleText(
  documentText: string,
  part: string,
): { heading: string; text: string } | null {
  const pattern = partHeadingPattern(part);
  let start = -1;
  let heading = "";
  for (const match of documentText.matchAll(pattern)) {
    const title = (match[2] || "").trim();
    if (/^\[(?:REDESIGNATED|RESERVED|REMOVED)\b/i.test(title)) continue;
    const newline = match[1] ? match[1].length : 0;
    start = (match.index ?? 0) + newline;
    heading = match[0]
      .replace(/^\n/, "")
      .trim()
      .replace(/[ \t]+/g, " ");
  }
  if (start < 0) return null;
  const rest = documentText.slice(start);
  const next = rest.slice(1).search(/\n[ \t]*PART\s+\d+/i);
  const text = (next === -1 ? rest : rest.slice(0, next + 1)).trim();
  if (!text) return null;
  return { heading, text };
}

export function detectPartRedesignation(
  documentText: string,
  part: string,
): { toPart: string } | null {
  const escaped = part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const bracket = documentText.match(
    new RegExp(
      String.raw`PART\s+${escaped}\s*(?:--|—|–|-)\s*\[REDESIGNATED AS PART\s+(\d+)\]`,
      "i",
    ),
  );
  if (bracket) return { toPart: bracket[1] };
  const sentence = documentText.match(
    new RegExp(
      String.raw`redesignates part\s+${escaped}\s+as part\s+(\d+)`,
      "i",
    ),
  );
  if (sentence) return { toPart: sentence[1] };
  return null;
}

/** Last `Sec. 15.11` block in a part restatement. */
export function extractSectionRuleText(
  partText: string,
  section: string,
): string | null {
  const id = normalizeCfrSectionId(section);
  if (!/^\d+\.\d+[A-Za-z0-9-]*$/.test(id)) return null;
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // A heading is "Sec. 15.11 Reserve assets." A cross-reference such as
  // "Sec. 15.11(b)" or "Sec. 15.11 or other assets" is not a heading.
  const pattern = new RegExp(
    String.raw`(^|\n)[ \t]*Sec\.\s+${escaped}\b(?!\s*\()[ \t]+[A-Z][^\n]*`,
    "g",
  );
  let start = -1;
  let markerLength = 0;
  for (const match of partText.matchAll(pattern)) {
    const newline = match[1] ? match[1].length : 0;
    start = (match.index ?? 0) + newline;
    markerLength = match[0].length - newline;
  }
  if (start < 0) return null;
  const rest = partText.slice(start);
  const next = rest
    .slice(markerLength)
    .search(
      /\n[ \t]*(?:Sec\.\s+\d+\.\d+[A-Za-z0-9-]*\b(?!\s*\()[ \t]+[A-Z]|PART\s+\d+|Subpart\s+)/,
    );
  const text = (next === -1 ? rest : rest.slice(0, markerLength + next)).trim();
  return text || null;
}

export function listSectionLabels(partText: string): string[] {
  const labels: string[] = [];
  const seen = new Set<string>();
  for (const match of partText.matchAll(
    /^[ \t]*Sec\.\s+(\d+\.\d+[A-Za-z0-9-]*)\b(?!\s*\()[ \t]+([A-Z][^\n]+)/gm,
  )) {
    if (seen.has(match[1])) continue;
    seen.add(match[1]);
    labels.push(`${match[1]} ${match[2].trim()}`);
  }
  return labels;
}

export function nextSectionAfter(
  text: string,
  shownChars: number,
): string | null {
  const match = text
    .slice(shownChars)
    .match(/Sec\.\s+(\d+\.\d+[A-Za-z0-9-]*)\b(?!\s*\()[ \t]+[A-Z]/);
  return match ? match[1] : null;
}

export interface AsOfSourceAmendment {
  citation: string;
  effectiveDate?: string | null;
  text?: string;
  loaded: boolean;
}

export function composePartAsOf(args: {
  part: string;
  section?: string;
  asOf: string;
  currentText: string;
  amendments: AsOfSourceAmendment[];
}): {
  mode: "current" | "redesignated" | "replaced";
  text: string;
  applied: string[];
  later: string[];
  sectionMissing: boolean;
} {
  const applied: string[] = [];
  const later: string[] = [];
  let text = args.currentText;
  let mode: "current" | "redesignated" | "replaced" = "current";
  const ordered = [...args.amendments].sort((a, b) =>
    (a.effectiveDate || "9999-99-99").localeCompare(
      b.effectiveDate || "9999-99-99",
    ),
  );
  for (const item of ordered) {
    if (!item.loaded || !item.text) {
      later.push(`${item.citation}: text was not loaded`);
      continue;
    }
    if (!item.effectiveDate || item.effectiveDate > args.asOf) {
      later.push(
        item.effectiveDate
          ? `${item.citation} effective ${item.effectiveDate}`
          : `${item.citation}: no effective date`,
      );
      continue;
    }
    const moved = detectPartRedesignation(item.text, args.part);
    const rule = extractPartRuleText(item.text, args.part);
    if (moved) {
      mode = "redesignated";
      text = "";
      applied.push(
        `${item.effectiveDate}: ${item.citation} redesignates part ${args.part} as part ${moved.toPart}`,
      );
    }
    if (rule) {
      mode = "replaced";
      text = rule.text;
      applied.push(
        `${item.effectiveDate}: ${item.citation} sets the text of part ${args.part}`,
      );
    }
    if (!moved && !rule) {
      applied.push(
        `${item.effectiveDate}: ${item.citation} is effective and does not restate part ${args.part}`,
      );
    }
  }
  let sectionMissing = false;
  if (args.section && mode === "replaced") {
    const sectionText = extractSectionRuleText(text, args.section);
    if (sectionText) text = sectionText;
    else sectionMissing = true;
  }
  return { mode, text, applied, later, sectionMissing };
}

function focusLoadedAmendment(
  item: LoadedAmendment,
  part: string | undefined,
  section: string | undefined,
): void {
  if (!part || !item.text || item.abstractOnly) return;
  const rule = extractPartRuleText(item.text, part);
  if (!rule) return;
  item.codifiedRule = true;
  if (!section) {
    item.text = rule.text;
    return;
  }
  const sectionText = extractSectionRuleText(rule.text, section);
  if (sectionText) {
    item.text = sectionText;
    item.sectionLabel = normalizeCfrSectionId(section);
    return;
  }
  item.text = rule.text;
  item.sectionMissing = true;
  item.sectionLabel = normalizeCfrSectionId(section);
}

export interface LoadedAmendment {
  link: AmendmentLink;
  loaded: boolean;
  reason?: string;
  title?: string;
  documentType?: string;
  publicationDate?: string;
  effectiveDate?: string | null;
  officialUrl?: string | null;
  documentCitation?: string | null;
  text?: string;
  /** True when only the Federal Register abstract was available. */
  abstractOnly?: boolean;
  /** True when `text` is the CFR rule text rather than the preamble. */
  codifiedRule?: boolean;
  /** Section id when `text` was narrowed to one section, for example `15.11`. */
  sectionLabel?: string;
  /** The requested section is not in this document's rule text. */
  sectionMissing?: boolean;
  /** True when the source stopped before the end of the document. */
  truncated?: boolean;
}

export function formatPublishedAmendments(items: LoadedAmendment[]): string {
  if (items.length === 0) return "";
  const blocks = items.map((item) => {
    const lines: string[] = [];
    lines.push(`### ${item.link.citation}`);
    lines.push(
      item.link.raw.endsWith(".") ? item.link.raw : `${item.link.raw}.`,
    );
    if (!item.loaded) {
      lines.push(
        `The text for ${item.link.citation} was not loaded: ${item.reason || "not found"}.`,
      );
      return lines.join("\n");
    }
    lines.push(`**Citation:** ${item.link.citation}`);
    if (item.documentCitation && item.documentCitation !== item.link.citation) {
      lines.push(`**Document citation:** ${item.documentCitation}`);
    }
    lines.push(
      `**Publication date:** ${item.publicationDate || item.link.published}`,
    );
    if (item.effectiveDate) {
      lines.push(`**Effective date:** ${item.effectiveDate}`);
    }
    if (item.title) lines.push(`**Title:** ${item.title}`);
    if (item.documentType)
      lines.push(`**Document type:** ${item.documentType}`);
    if (item.officialUrl) lines.push(`**Official URL:** ${item.officialUrl}`);
    if (item.sectionMissing && item.sectionLabel) {
      lines.push("");
      lines.push(
        `This amendment does not contain § ${item.sectionLabel}. Sections it does set:`,
      );
      const labels = listSectionLabels(item.text || "");
      lines.push(
        labels.length
          ? labels.map((label) => `- ${label}`).join("\n")
          : item.text || "",
      );
    } else if (item.text && item.text.trim()) {
      const raw = item.text.trim().replace(/\n\n\.\.\.\[truncated\]$/, "");
      const maxChars = item.codifiedRule
        ? PART_RULE_MAX_CHARS
        : AMENDMENT_TEXT_MAX_CHARS;
      const limited = truncateLegalText(raw, maxChars);
      const truncated = limited.truncated || Boolean(item.truncated);
      const nextSection = truncated ? nextSectionAfter(raw, maxChars) : null;
      lines.push("");
      if (item.abstractOnly) {
        lines.push("#### Abstract");
        lines.push(
          "The full rule text could not be downloaded. This is the Federal Register abstract.",
        );
        lines.push(limited.text);
      } else if (item.codifiedRule && truncated) {
        const where = item.sectionLabel
          ? `§ ${item.sectionLabel}`
          : "this CFR part";
        lines.push(
          `#### Rule text for ${where} (truncated to ${maxChars} characters)`,
        );
        lines.push(
          "Preamble omitted. This is the regulatory text printed for the part.",
        );
        lines.push(limited.text);
        const hint = nextSection
          ? ` Pass section "${nextSection}" to read from there.`
          : "";
        lines.push(
          `\n_Rule text was truncated to ${maxChars} characters.${hint}_`,
        );
      } else if (item.codifiedRule) {
        const where = item.sectionLabel
          ? `§ ${item.sectionLabel}`
          : "this CFR part";
        lines.push(`#### Rule text for ${where}`);
        lines.push(
          "Preamble omitted. This is the regulatory text printed for the part.",
        );
        lines.push(limited.text);
      } else if (truncated) {
        lines.push(
          `#### Amendment text (truncated to ${AMENDMENT_TEXT_MAX_CHARS} characters)`,
        );
        lines.push(limited.text);
        lines.push(
          `_Amendment text was truncated to ${AMENDMENT_TEXT_MAX_CHARS} characters._`,
        );
      } else {
        lines.push("#### Amendment text");
        lines.push(limited.text);
      }
    }
    return lines.join("\n");
  });
  return [
    "## Published Federal Register amendments",
    "",
    "These documents are published amendments and are NOT the text in force until their effective date.",
    "",
    blocks.join("\n\n"),
  ].join("\n");
}

export function validateDocumentFrom(
  from: unknown,
): string | { error: string } | undefined {
  if (from === undefined || from === null) return undefined;
  if (typeof from !== "string") {
    return {
      error:
        "from must be a short continuation token (letters, numbers, underscores, dots, colons, or hyphens).",
    };
  }
  const token = from.trim();
  if (token === "") return undefined;
  if (!FROM_TOKEN.test(token)) {
    return {
      error:
        "from must be a short continuation token (letters, numbers, underscores, dots, colons, or hyphens).",
    };
  }
  return token;
}

function citationRowKey(row: PandexCitationRow): string {
  return [row.id, row.target, row.title, row.quote].filter(Boolean).join("|");
}

/** Next citations page. Pandex puts this in `next_offset` or in the note as `offset=5`. */
export function citationNextOffset(
  note: string | null | undefined,
  nextOffset: number | null | undefined,
  current?: number,
): number | undefined {
  const fromNote = note?.match(/offset\s*=\s*(\d+)/);
  const parsed = fromNote ? Number(fromNote[1]) : undefined;
  const floor = current === undefined ? 0 : current;
  const candidates = [parsed, nextOffset].filter(
    (value): value is number =>
      typeof value === "number" && Number.isFinite(value) && value > floor,
  );
  if (candidates.length === 0) return undefined;
  return Math.min(...candidates);
}

export function citationCoverageNote(
  shown: number,
  total: number | undefined,
  requested: number,
  reason?: string,
): string | null {
  const incomplete = shown < requested;
  const why = reason ? ` (${reason})` : "";
  if (typeof total === "number") {
    if (shown >= total) return null;
    if (incomplete) {
      return `Showing ${shown} of ${total}. Further rows were not returned in this response${why}.`;
    }
    return `Showing ${shown} of ${total}.`;
  }
  if (incomplete) {
    return `Showing ${shown} citation(s). Further rows were not returned in this response${why}.`;
  }
  return null;
}

export interface AmendmentSources {
  searchPandexFederalRegister: (
    citation: string,
  ) => Promise<PandexSearchHit[] | { error: string }>;
  readPandexDocument: (
    id: string,
    element?: string,
  ) => Promise<
    | {
        title?: string;
        url?: string | null;
        date?: string | null;
        docType?: string;
        effectiveDate?: string | null;
        text: string;
        truncated: boolean;
      }
    | { error: string }
  >;
  findFederalRegister: (
    link: AmendmentLink,
    cfr?: { title: number; part?: string },
  ) => Promise<{ document: FederalRegisterPageDocument } | { error: string }>;
  readFederalRegisterText: (
    doc: FederalRegisterPageDocument,
  ) => Promise<{ text: string; abstractOnly?: boolean } | { error: string }>;
}

function citationInHit(hit: PandexSearchHit, citation: string): boolean {
  const hay = [hit.title, hit.title_full, hit.path, hit.text, hit.id, hit.url]
    .filter((part): part is string => Boolean(part))
    .join("\n");
  const pattern = citation.trim().replace(/\s+/g, "\\s+");
  return new RegExp(`\\b${pattern}\\b`, "i").test(hay);
}

async function loadOneAmendment(
  link: AmendmentLink,
  sources: AmendmentSources,
  cfr?: { title: number; part?: string },
): Promise<LoadedAmendment> {
  let pandexMiss = "";
  try {
    const found = await sources.searchPandexFederalRegister(link.citation);
    if (!("error" in found)) {
      const hit = found.find(
        (candidate) => candidate.id && citationInHit(candidate, link.citation),
      );
      if (hit?.id) {
        const read = await sources.readPandexDocument(hit.id, hit.element);
        if (!("error" in read)) {
          return {
            link,
            loaded: true,
            title: read.title,
            documentType: read.docType,
            publicationDate: read.date || link.publishedIso || link.published,
            effectiveDate: read.effectiveDate,
            officialUrl: read.url,
            documentCitation: link.citation,
            text: read.text,
            truncated: read.truncated,
          };
        }
        pandexMiss = read.error;
      }
    } else {
      pandexMiss = found.error;
    }
  } catch (error) {
    pandexMiss = error instanceof Error ? error.message : "not found";
  }

  let fr: { document: FederalRegisterPageDocument } | { error: string };
  try {
    fr = await sources.findFederalRegister(link, cfr);
  } catch (error) {
    fr = { error: error instanceof Error ? error.message : "not found" };
  }
  if ("error" in fr) {
    const reason = pandexMiss ? `${fr.error}. Pandex: ${pandexMiss}` : fr.error;
    return { link, loaded: false, reason };
  }
  let body: { text: string; abstractOnly?: boolean } | { error: string };
  try {
    body = await sources.readFederalRegisterText(fr.document);
  } catch (error) {
    body = { error: error instanceof Error ? error.message : "not found" };
  }
  if ("error" in body) {
    return { link, loaded: false, reason: body.error };
  }
  return {
    link,
    loaded: true,
    title: fr.document.title,
    documentType: fr.document.documentType,
    publicationDate:
      fr.document.publicationDate || link.publishedIso || link.published,
    effectiveDate: fr.document.effectiveOn,
    officialUrl: fr.document.htmlUrl || null,
    documentCitation: fr.document.citation,
    text: body.text,
    abstractOnly: body.abstractOnly,
  };
}

export async function loadPublishedAmendments(
  text: string,
  sources: AmendmentSources,
  cfr?: { title: number; part?: string; section?: string },
): Promise<LoadedAmendment[]> {
  const links = parseAmendmentLinks(text);
  const loaded: LoadedAmendment[] = [];
  for (const link of links) {
    const item = await loadOneAmendment(link, sources, cfr);
    focusLoadedAmendment(item, cfr?.part, cfr?.section);
    loaded.push(item);
  }
  return loaded;
}

export async function resolvePublishedAmendments(
  text: string,
  sources: AmendmentSources,
  cfr?: { title: number; part?: string; section?: string },
): Promise<string> {
  const loaded = await loadPublishedAmendments(text, sources, cfr);
  if (loaded.length === 0) return "";
  return formatPublishedAmendments(loaded);
}

function renderAsOfPart(args: {
  title: number;
  part: string;
  section?: string;
  asOf: string;
  today: string;
  composed: ReturnType<typeof composePartAsOf>;
}): string {
  const target = args.section
    ? `${args.title} CFR § ${args.section}`
    : `${args.title} CFR Part ${args.part}`;
  const lines: string[] = [`# ${target} as of ${args.asOf}`];
  lines.push(`**As of:** ${args.asOf}`);
  lines.push(`**Compared with:** the eCFR text in force on ${args.today}.`);
  if (args.composed.mode === "replaced") {
    lines.push(
      "**Version:** regulatory text from the published amendment effective on or before this date. This is not the eCFR text in force today.",
    );
  } else if (args.composed.mode === "redesignated") {
    lines.push(
      "**Version:** a published amendment effective on or before this date redesignates this part. No replacement text is effective yet.",
    );
  } else {
    lines.push(
      "**Version:** no published amendment effective on or before this date replaces this part. The text below is the current eCFR.",
    );
  }
  if (args.composed.applied.length) {
    lines.push("**Amendments applied:**");
    for (const line of args.composed.applied) lines.push(`- ${line}`);
  }
  if (args.composed.later.length) {
    lines.push("**Not applied (effective later, or not loaded):**");
    for (const line of args.composed.later) lines.push(`- ${line}`);
  }
  if (args.composed.sectionMissing && args.section) {
    lines.push(
      `Section ${args.section} is not in the regulatory text effective on this date.`,
    );
    const labels = listSectionLabels(args.composed.text);
    if (labels.length) {
      lines.push(labels.map((label) => `- ${label}`).join("\n"));
    }
    return lines.join("\n");
  }
  if (args.composed.mode === "redesignated") {
    lines.push(
      "\nThe current text of this part is not shown, because the redesignation removes it before this date.",
    );
    return lines.join("\n");
  }
  const maxChars =
    args.composed.mode === "replaced"
      ? PART_RULE_MAX_CHARS
      : LEGAL_TEXT_MAX_CHARS;
  const limited = truncateLegalText(args.composed.text, maxChars);
  const nextSection = limited.truncated
    ? nextSectionAfter(args.composed.text, maxChars)
    : null;
  lines.push(
    limited.truncated
      ? `\n## Text (truncated to ${maxChars} characters)\n`
      : "\n## Text\n",
  );
  lines.push(limited.text);
  if (limited.truncated) {
    const hint = nextSection
      ? ` Pass section "${nextSection}" to read from there.`
      : "";
    lines.push(`\n_Text was truncated to ${maxChars} characters.${hint}_`);
  }
  return lines.join("\n");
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

interface ReadLimits {
  maxChars: number;
  maxPages: number;
  from?: string;
  /** When set, stop once a later element id is a different section. */
  stayOnElement?: string;
}

export function elementStaysOn(
  elementId: string | undefined,
  requested: string | undefined,
): boolean {
  if (!requested || !elementId) return true;
  if (elementId === requested) return true;
  if (
    elementId.startsWith(`${requested}_`) ||
    elementId.startsWith(`${requested}-`)
  ) {
    return true;
  }
  // Another article is the next section. Notes and editorial elements stay.
  if (/^art_/i.test(requested) && /^art_/i.test(elementId)) return false;
  return true;
}

export function takeElementsForSection(
  elements: PandexDocElement[],
  requested?: string,
): { elements: PandexDocElement[]; leftSection: boolean } {
  if (!requested) return { elements, leftSection: false };
  const kept: PandexDocElement[] = [];
  for (const element of elements) {
    if (element.element && !elementStaysOn(element.element, requested)) {
      return { elements: kept, leftSection: true };
    }
    kept.push(element);
  }
  return { elements: kept, leftSection: false };
}

export function visibleDocumentNote(
  note: string | null | undefined,
  truncated: boolean,
): string | null {
  if (!note) return null;
  if (!truncated && /read on with\s+`?from`?/i.test(note)) return null;
  return note;
}

async function readDocument(
  id: string,
  elementCandidates: string[],
  limits: ReadLimits,
): Promise<
  | {
      doc: PandexDocumentResponse;
      text: string;
      truncated: boolean;
      element?: string;
      next: string | null;
      maxChars: number;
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
  if (limits.from) {
    try {
      first = await fetchPage(undefined, limits.from);
      chosen = limits.from;
    } catch (error) {
      const httpError =
        error instanceof PandexHttpError ? error : formatPandexError(error);
      return { error: httpError.message };
    }
  } else {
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
  }
  if (!first) {
    return { error: lastError?.message || "Pandex document request failed." };
  }

  const stay = limits.stayOnElement;
  let leftSection = false;
  const firstSlice = takeElementsForSection(first.elements || [], stay);
  leftSection = firstSlice.leftSection;
  const chunks: string[] = [elementsToText(firstSlice.elements)];
  const seen = new Set<string>();
  let next = leftSection ? null : first.next || null;
  for (let page = 1; page < limits.maxPages && next && !leftSection; page++) {
    if (chunks.join("\n\n").length >= limits.maxChars) break;
    if (seen.has(next)) break;
    seen.add(next);
    try {
      const doc = await fetchPage(undefined, next);
      const slice = takeElementsForSection(doc.elements || [], stay);
      const chunk = elementsToText(slice.elements);
      if (chunk) chunks.push(chunk);
      leftSection = slice.leftSection;
      next = leftSection ? null : doc.next || null;
    } catch (error) {
      const httpError =
        error instanceof PandexHttpError ? error : formatPandexError(error);
      chunks.push(`\n\n_Stopped reading early: ${httpError.message}_`);
      break;
    }
  }

  const combined = chunks.join("\n\n").trim();
  const limited = truncateLegalText(combined, limits.maxChars);
  const elementId =
    first.elements?.find((element) => element.element)?.element ||
    chosen ||
    undefined;
  return {
    doc: first,
    text: limited.text,
    truncated: limited.truncated || Boolean(next),
    element: elementId,
    next,
    maxChars: limits.maxChars,
  };
}

function renderDocumentText(
  lines: string[],
  text: string,
  truncated: boolean,
  maxChars: number,
  next?: string | null,
  note?: string | null,
): string {
  if (!text) {
    lines.push("\n_Pandex returned the document but no section text._");
  } else if (truncated) {
    lines.push(`\n## Text (truncated to ${maxChars} characters)\n`);
    lines.push(text);
    const cursor = next ? ` Continue by passing from \`${next}\`.` : "";
    lines.push(`\n_Text was truncated to ${maxChars} characters.${cursor}_`);
  } else {
    lines.push("\n## Text\n");
    lines.push(text);
  }
  if (note) lines.push(`\n${note}`);
  return lines.join("\n");
}

function defaultAmendmentSources(): AmendmentSources {
  return {
    searchPandexFederalRegister: async (citation) => {
      try {
        const response = await pandexPost<PandexSearchResponse>("/v1/search", {
          query: citation,
          source: FEDERAL_REGISTER_SOURCE,
          limit: 5,
        });
        return Array.isArray(response.hits) ? response.hits : [];
      } catch (error) {
        const httpError =
          error instanceof PandexHttpError ? error : formatPandexError(error);
        return { error: httpError.message };
      }
    },
    readPandexDocument: async (id, element) => {
      const read = await readDocument(id, element ? [element] : [], {
        maxChars: AMENDMENT_TEXT_MAX_CHARS,
        maxPages: MAX_DOCUMENT_PAGES,
      });
      if ("error" in read) return { error: read.error };
      return {
        title: read.doc.title,
        url: read.doc.url,
        date: read.doc.date,
        docType: read.doc.doc_type,
        effectiveDate: read.doc.in_force_from ?? null,
        text: read.text.replace(/\n\n\.\.\.\[truncated\]$/, ""),
        truncated: read.truncated,
      };
    },
    findFederalRegister: (link, cfr) =>
      federalRegisterApi.findDocumentByVolumeAndPage(link.volume, link.page, {
        publicationDate: link.publishedIso,
        cfrTitle: cfr?.title,
        cfrPart: cfr?.part,
      }),
    readFederalRegisterText: (doc) => federalRegisterApi.readDocumentBody(doc),
  };
}

function sectionReadLimits(from?: string, stayOnElement?: string): ReadLimits {
  return {
    maxChars: SECTION_TEXT_MAX_CHARS,
    maxPages: SECTION_MAX_PAGES,
    from,
    stayOnElement,
  };
}

function partReadLimits(from?: string): ReadLimits {
  return {
    maxChars: LEGAL_TEXT_MAX_CHARS,
    maxPages: MAX_DOCUMENT_PAGES,
    from,
  };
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
      limit: SEARCH_FETCH_LIMIT,
    });
    const hits = rankSearchHits(
      q,
      Array.isArray(response.hits) ? response.hits : [],
      capped,
    );
    return formatSearchResults(
      "United States Code search",
      q,
      { ...response, hits },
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
  from?: unknown;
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
  const from = validateDocumentFrom(args?.from);
  if (from && typeof from !== "string") return from.error;

  // The US Code example posts the section number as written ("1983").
  // The element id in that response is "art_1983". Try the written number
  // first, then the element id. A 404 is not charged against the daily limit.
  const read = await readDocument(
    locator.id,
    [locator.section, locator.element],
    sectionReadLimits(
      typeof from === "string" ? from : undefined,
      locator.element,
    ),
  );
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
  const body = renderDocumentText(
    lines,
    read.text,
    read.truncated,
    read.maxChars,
    read.next,
    visibleDocumentNote(read.doc.note, read.truncated),
  );
  const amendments = await resolvePublishedAmendments(
    read.text,
    defaultAmendmentSources(),
  );
  return amendments ? `${body}\n\n${amendments}` : body;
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
      limit: SEARCH_FETCH_LIMIT,
    });
    const hits = rankSearchHits(
      q,
      Array.isArray(response.hits) ? response.hits : [],
      capped,
    );
    return formatSearchResults(
      "Code of Federal Regulations search",
      q,
      { ...response, hits },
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
  from?: unknown;
}): Promise<string> {
  const missing = requireKey();
  if (missing) return missing;
  const asOf = resolveCfrAsOf(args?.at);
  if ("message" in asOf) return asOf.message;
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
  const from = validateDocumentFrom(args?.from);
  if (from && typeof from !== "string") return from.error;

  const candidates = [locator.element, locator.section].filter(
    (value): value is string => Boolean(value),
  );
  const continuation = typeof from === "string" ? from : undefined;
  let sectionMissingToday = false;
  let read = await readDocument(
    locator.id,
    candidates,
    locator.section
      ? sectionReadLimits(continuation, locator.element)
      : partReadLimits(continuation),
  );
  if ("error" in read && locator.section) {
    const partRead = await readDocument(locator.id, [], partReadLimits());
    if (!("error" in partRead)) {
      sectionMissingToday = true;
      read = partRead;
    }
  }
  if ("error" in read) {
    const target = locator.section
      ? `${locator.title} CFR § ${locator.section}`
      : `${locator.title} CFR Part ${locator.part}`;
    return `Could not resolve ${target} (document ${locator.id}). ${read.error}`;
  }
  if (asOf.future) {
    let linkText = read.text;
    if (parseAmendmentLinks(linkText).length === 0) {
      const partRead = await readDocument(locator.id, [], partReadLimits());
      if (!("error" in partRead)) linkText = partRead.text;
    }
    const loaded = await loadPublishedAmendments(
      linkText,
      defaultAmendmentSources(),
      { title: locator.title, part: locator.part },
    );
    const composed = composePartAsOf({
      part: locator.part,
      section: locator.section,
      asOf: asOf.future,
      currentText: sectionMissingToday ? "" : read.text,
      amendments: loaded.map((item) => ({
        citation: item.documentCitation || item.link.citation,
        effectiveDate: item.effectiveDate,
        text: item.text,
        loaded: item.loaded,
      })),
    });
    if (sectionMissingToday && composed.mode !== "replaced") {
      composed.sectionMissing = true;
    }
    return renderAsOfPart({
      title: locator.title,
      part: locator.part,
      section: locator.section,
      asOf: asOf.future,
      today: calendarToday(),
      composed,
    });
  }
  if (sectionMissingToday) {
    const amendments = await resolvePublishedAmendments(
      read.text,
      defaultAmendmentSources(),
      {
        title: locator.title,
        part: locator.part,
        section: locator.section,
      },
    );
    const target = `${locator.title} CFR § ${locator.section}`;
    if (!amendments) {
      return `${target} is not in the current eCFR, and no published amendment linked from this part contains it.`;
    }
    return `# ${target}\n\nThis section is not in the current eCFR. The text below is from a published amendment and is not in force until its effective date.\n\n${amendments}`;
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
  const body = renderDocumentText(
    lines,
    read.text,
    read.truncated,
    read.maxChars,
    read.next,
    visibleDocumentNote(read.doc.note, read.truncated),
  );
  let amendmentSource = read.text;
  if (locator.section && parseAmendmentLinks(amendmentSource).length === 0) {
    const partRead = await readDocument(locator.id, [], partReadLimits());
    if (!("error" in partRead)) amendmentSource = partRead.text;
  }
  const amendments = await resolvePublishedAmendments(
    amendmentSource,
    defaultAmendmentSources(),
    {
      title: locator.title,
      part: locator.part,
      section: locator.section,
    },
  );
  return amendments ? `${body}\n\n${amendments}` : body;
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

  const fetchCitationPage = (element: string, offset?: number) => {
    const body: Record<string, unknown> = {
      id: locator.id,
      element,
      limit: capped,
      direction: "in",
      order: "leading",
      max_tokens: 8000,
    };
    if (offset !== undefined) body.offset = offset;
    return pandexPost<PandexCitationsResponse>("/v1/citations", body);
  };

  const collect = async (
    element: string,
  ): Promise<
    | {
        response: PandexCitationsResponse;
        held: PandexCitationRow[];
        notHeld: PandexCitationRow[];
        pageError?: string;
      }
    | { error: PandexHttpError }
  > => {
    const held: PandexCitationRow[] = [];
    const notHeld: PandexCitationRow[] = [];
    let first: PandexCitationsResponse | null = null;
    let offset: number | undefined;
    const seenOffsets = new Set<number>();
    let pageError: string | undefined;
    for (let request = 0; request < MAX_CITATION_REQUESTS; request++) {
      if (held.length + notHeld.length >= capped) break;
      if (offset !== undefined) {
        if (seenOffsets.has(offset)) break;
        seenOffsets.add(offset);
      }
      let page: PandexCitationsResponse;
      try {
        page = await fetchCitationPage(element, offset);
      } catch (error) {
        const httpError =
          error instanceof PandexHttpError ? error : formatPandexError(error);
        if (!first) return { error: httpError };
        pageError = httpError.message;
        break;
      }
      if (!first) first = page;
      const pageHeld = Array.isArray(page.held) ? page.held : [];
      const pageNotHeld = Array.isArray(page.not_held) ? page.not_held : [];
      if (pageHeld.length === 0 && pageNotHeld.length === 0) {
        if (offset !== undefined) {
          pageError = "Pandex returned no further citations";
        }
        break;
      }
      const freshHeld = pageHeld.filter(
        (row) =>
          !held.some((seen) => citationRowKey(seen) === citationRowKey(row)),
      );
      const freshNotHeld = pageNotHeld.filter(
        (row) =>
          !notHeld.some((seen) => citationRowKey(seen) === citationRowKey(row)),
      );
      if (freshHeld.length === 0 && freshNotHeld.length === 0) break;
      held.push(...freshHeld);
      notHeld.push(...freshNotHeld);
      const next = citationNextOffset(page.note, page.next_offset, offset);
      if (next === undefined) break;
      offset = next;
    }
    return {
      response: first as PandexCitationsResponse,
      held,
      notHeld,
      pageError,
    };
  };

  let collected: Awaited<ReturnType<typeof collect>>;
  try {
    collected = await collect(locator.section);
  } catch (error) {
    const httpError =
      error instanceof PandexHttpError ? error : formatPandexError(error);
    collected = { error: httpError };
  }
  if ("error" in collected && collected.error.status === 404) {
    if (locator.section !== locator.element) {
      collected = await collect(locator.element);
    }
  }
  if ("error" in collected) {
    const httpError = collected.error;
    if (httpError.status === 404) {
      return `Could not resolve ${locator.title} U.S.C. § ${locator.section} (document ${locator.id}, element ${locator.element}). ${httpError.message}`;
    }
    return `**Error looking up citations for ${locator.title} U.S.C. § ${locator.section}:** ${httpError.message}`;
  }

  const shownHeld: PandexCitationRow[] = [];
  const shownNotHeld: PandexCitationRow[] = [];
  let shown = 0;
  for (const row of collected.held) {
    if (shown >= capped) break;
    shownHeld.push(row);
    shown += 1;
  }
  for (const row of collected.notHeld) {
    if (shown >= capped) break;
    shownNotHeld.push(row);
    shown += 1;
  }

  const response = collected.response;
  const elementId = response.element || locator.element;
  const header = `# Citations of ${locator.title} U.S.C. § ${locator.section}\n\n**Document id:** ${response.id || locator.id}\n**Element id:** ${elementId}\n**Order:** leading first`;
  if (shown === 0) {
    const note = response.note ? `\n\n${response.note}` : "";
    return `${header}\n\nNo citations were returned for this section. Pandex did not list any document that cites it.${note}`;
  }
  const parts: string[] = [header];
  if (typeof response.total === "number") {
    parts.push(`**Total:** ${response.total}`);
  }
  const coverage = citationCoverageNote(
    shown,
    response.total,
    capped,
    collected.pageError,
  );
  if (coverage) parts.push(`**${coverage}**`);
  if (shownHeld.length) {
    parts.push(`## Held by Pandex\n\n${formatCitationRows(shownHeld, 1)}`);
  }
  if (shownNotHeld.length) {
    parts.push(
      `## Cited as written (not held)\n\n${formatCitationRows(shownNotHeld, shownHeld.length + 1)}`,
    );
  }
  if (response.note && !collected.pageError) parts.push(response.note);
  return parts.join("\n\n");
}
