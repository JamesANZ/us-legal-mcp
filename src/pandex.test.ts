import assert from "node:assert/strict";
import {
  citationCoverageNote,
  citationNextOffset,
  composePartAsOf,
  detectPartRedesignation,
  extractPartRuleText,
  extractSectionRuleText,
  cfrLocator,
  elementStaysOn,
  takeElementsForSection,
  visibleDocumentNote,
  cfrPointInTimeMessage,
  formatPublishedAmendments,
  getCfrText,
  getUsCodeCitations,
  getUsCodeSection,
  missingPandexKeyMessage,
  parseAmendmentLinks,
  parseFrPublicationDate,
  parseUsCodeCitation,
  rankSearchHits,
  resolveCfrAsOf,
  resolvePublishedAmendments,
  searchCfr,
  searchUsCode,
  usCodeLocator,
  usCodePointInTimeMessage,
  validateDocumentFrom,
  type AmendmentSources,
  type LoadedAmendment,
} from "./pandex.js";
import {
  govinfoFederalRegisterHtml,
  isBlockedRegisterText,
  selectFederalRegisterPageDocument,
  stripFederalRegisterMarkup,
  type FederalRegisterPageDocument,
} from "./us-legal-apis.js";

const fromCitation = parseUsCodeCitation("42 U.S.C. § 1983");
assert.ok(fromCitation);
assert.equal(fromCitation.title, 42);
assert.equal(fromCitation.section, "1983");
assert.equal(fromCitation.id, "us.uscode_olrc:usc42");
assert.equal(fromCitation.element, "art_1983");

const fromParts = usCodeLocator(42, "1983");
assert.ok(!("error" in fromParts));
if ("error" in fromParts) throw new Error(fromParts.error);
assert.equal(fromParts.id, fromCitation.id);
assert.equal(fromParts.element, fromCitation.element);

assert.equal(parseUsCodeCitation("42 USC 1983")?.element, "art_1983");
assert.equal(
  parseUsCodeCitation("42 U.S.C. section 1983")?.id,
  "us.uscode_olrc:usc42",
);

const lettered = usCodeLocator("42", "1983a");
assert.ok(!("error" in lettered));
if ("error" in lettered) throw new Error(lettered.error);
assert.equal(lettered.id, "us.uscode_olrc:usc42");
assert.equal(lettered.section, "1983a");
assert.equal(lettered.element, "art_1983a");

const part = cfrLocator(40, 98);
assert.ok(!("error" in part));
if ("error" in part) throw new Error(part.error);
assert.equal(part.id, "us.ecfr:40/98");
assert.equal(part.element, undefined);

const section = cfrLocator(12, "1026", "§ 1026.1");
assert.ok(!("error" in section));
if ("error" in section) throw new Error(section.error);
assert.equal(section.id, "us.ecfr:12/1026");
assert.equal(section.section, "1026.1");
assert.equal(section.element, "art_1026.1");

assert.match(missingPandexKeyMessage(), /PANDEX_API_KEY/);
assert.match(missingPandexKeyMessage(), /https:\/\/pandex\.io\/key/);
assert.match(usCodePointInTimeMessage(), /current/);
assert.match(usCodePointInTimeMessage(), /release point/i);
assert.match(cfrPointInTimeMessage(), /current eCFR/);

const previousKey = process.env.PANDEX_API_KEY;
delete process.env.PANDEX_API_KEY;

assert.match(await searchUsCode("civil rights", 5), /PANDEX_API_KEY/);
assert.match(
  await getUsCodeSection({ title: 42, section: "1983" }),
  /PANDEX_API_KEY/,
);
assert.match(await searchCfr("greenhouse gas reporting"), /PANDEX_API_KEY/);
assert.match(await getCfrText({ title: 40, part: 98 }), /PANDEX_API_KEY/);
assert.match(
  await getUsCodeCitations({ title: 42, section: "1983" }),
  /PANDEX_API_KEY/,
);

// A missing key is reported even when the caller also passed a historical date.
assert.match(
  await getUsCodeSection({ title: 42, section: "1983", at: "2010-01-01" }),
  /PANDEX_API_KEY/,
);

// With a key present, historical dates are refused before any HTTP call.
process.env.PANDEX_API_KEY = "unit-test-not-a-real-key";
assert.match(
  await getUsCodeSection({ title: 42, section: "1983", at: "2010-01-01" }),
  /release point/i,
);
assert.match(
  await getCfrText({ title: 40, part: 98, section: "98.1", at: "2010-01-01" }),
  /current eCFR/,
);

assert.match(
  await getCfrText({ title: 12, part: 15, from: "not a token" }),
  /from must be a short continuation token/,
);
assert.match(
  await getUsCodeSection({ title: 12, section: "5903", from: "../etc/passwd" }),
  /from must be a short continuation token/,
);
assert.equal(validateDocumentFrom("art_5903"), "art_5903");
assert.equal(validateDocumentFrom(" p_u1.next:2 "), "p_u1.next:2");
assert.equal(validateDocumentFrom(""), undefined);
assert.ok(
  typeof validateDocumentFrom("has space") === "object" &&
    "error" in (validateDocumentFrom("has space") as object),
);

if (previousKey === undefined) delete process.env.PANDEX_API_KEY;
else process.env.PANDEX_API_KEY = previousKey;

const part15Links = [
  "Link to an amendment published at 91 FR 67175, Oct. 23, 2026.",
  "Link to an amendment published at 91 FR 77502, Dec. 2, 2026.",
].join("\n");
const parsedLinks = parseAmendmentLinks(part15Links);
assert.equal(parsedLinks.length, 2);
assert.equal(parsedLinks[0].citation, "91 FR 67175");
assert.equal(parsedLinks[0].published, "Oct. 23, 2026");
assert.equal(parsedLinks[0].publishedIso, "2026-10-23");
assert.equal(parsedLinks[1].citation, "91 FR 77502");
assert.equal(parsedLinks[1].publishedIso, "2026-12-02");
assert.equal(parseFrPublicationDate("Dec. 2, 2026"), "2026-12-02");

const duplicated = parseAmendmentLinks(
  `${part15Links}\n${part15Links}\nLink to an amendment published at 90 FR 1, Jan. 2, 2020.\nLink to an amendment published at 89 FR 2, March 3, 2019.`,
);
assert.deepEqual(
  duplicated.map((link) => link.citation),
  ["91 FR 67175", "91 FR 77502", "90 FR 1"],
);

const occRule: FederalRegisterPageDocument = {
  documentNumber: "2026-21706",
  title:
    "Implementing the Guiding and Establishing National Innovation for U.S. Stablecoins Act for the Issuance of Stablecoins by Entities Subject to the Jurisdiction of the Office of the Comptroller of the Currency",
  documentType: "Rule",
  publicationDate: "2026-10-23",
  effectiveOn: "2027-01-18",
  citation: "91 FR 67000",
  volume: 91,
  startPage: 67000,
  endPage: 67194,
  htmlUrl:
    "https://www.federalregister.gov/documents/2026/10/23/2026-21706/implementing-the-guiding-and-establishing-national-innovation-for-us-stablecoins-act-for-the",
  cfrReferences: [
    { title: 12, part: "3" },
    { title: 12, part: "6" },
    { title: 12, part: "8" },
    { title: 12, part: "15" },
    { title: 12, part: "19" },
  ],
};
const fdtaRule: FederalRegisterPageDocument = {
  documentNumber: "2026-24423",
  title:
    "Financial Data Transparency Act Joint Data Standards; Redesignation of Regulations",
  documentType: "Rule",
  publicationDate: "2026-12-02",
  effectiveOn: "2027-01-04",
  citation: "91 FR 77501",
  volume: 91,
  startPage: 77501,
  endPage: 77502,
  htmlUrl:
    "https://www.federalregister.gov/documents/2026/12/02/2026-24423/financial-data-transparency-act-joint-data-standards-redesignation-of-regulations",
  cfrReferences: [
    { title: 12, part: "15" },
    { title: 12, part: "49" },
  ],
};
const deviceRule: FederalRegisterPageDocument = {
  documentNumber: "2026-24395",
  title:
    "Medical Devices; Cardiovascular Devices; Classification of the Temporary Coil Embolization Assist Device for Peripheral Vascular Use",
  documentType: "Rule",
  publicationDate: "2026-12-02",
  effectiveOn: "2026-12-02",
  citation: "91 FR 77502",
  volume: 91,
  startPage: 77502,
  endPage: 77504,
  htmlUrl:
    "https://www.federalregister.gov/documents/2026/12/02/2026-24395/medical-devices-cardiovascular-devices-classification-of-the-temporary-coil-embolization-assist",
  cfrReferences: [{ title: 21, part: "870" }],
};

assert.equal(
  selectFederalRegisterPageDocument([occRule, deviceRule], 91, 67175, {
    title: 12,
    part: "15",
  })?.documentNumber,
  "2026-21706",
);
assert.equal(
  selectFederalRegisterPageDocument([deviceRule, fdtaRule], 91, 77502, {
    title: 12,
    part: "15",
  })?.citation,
  "91 FR 77501",
);
assert.equal(
  selectFederalRegisterPageDocument([deviceRule, fdtaRule], 91, 77502)
    ?.citation,
  "91 FR 77502",
);

const loadedBlock = formatPublishedAmendments([
  {
    link: parsedLinks[0],
    loaded: true,
    title: occRule.title,
    documentType: occRule.documentType,
    publicationDate: occRule.publicationDate,
    effectiveDate: occRule.effectiveOn,
    officialUrl: occRule.htmlUrl,
    documentCitation: occRule.citation,
    text: "A".repeat(8001),
  },
  {
    link: parsedLinks[1],
    loaded: false,
    reason: "HTTP 404",
  },
] satisfies LoadedAmendment[]);
assert.match(loadedBlock, /Published Federal Register amendments/);
assert.match(loadedBlock, /NOT the text in force until their effective date/);
assert.match(loadedBlock, /91 FR 67175/);
assert.match(loadedBlock, /91 FR 67000/);
assert.match(loadedBlock, new RegExp(occRule.title));
assert.match(loadedBlock, /2026-10-23/);
assert.match(loadedBlock, /2027-01-18/);
assert.match(loadedBlock, /Rule/);
assert.match(
  loadedBlock,
  new RegExp(occRule.htmlUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
);
assert.match(loadedBlock, /truncated to 8000 characters/);
assert.match(
  loadedBlock,
  /Link to an amendment published at 91 FR 77502, Dec\. 2, 2026\./,
);
assert.match(
  loadedBlock,
  /The text for 91 FR 77502 was not loaded: HTTP 404\./,
);
assert.doesNotMatch(loadedBlock, /GENIUS Act rule/);

const sources: AmendmentSources = {
  searchPandexFederalRegister: async (citation) => {
    if (citation === "91 FR 67175") {
      return [
        {
          id: "us.federalregister:2026-21706",
          title: "91 FR 67175",
          text: "Published at 91 FR 67175.",
        },
      ];
    }
    return [
      { id: "us.federalregister:other", title: "Unrelated", text: "no cite" },
    ];
  },
  readPandexDocument: async (id) => {
    assert.equal(id, "us.federalregister:2026-21706");
    return {
      title: occRule.title,
      url: occRule.htmlUrl,
      date: "2026-10-23",
      docType: "Rule",
      effectiveDate: "2027-01-18",
      text: "Pandex amendment text.",
      truncated: false,
    };
  },
  findFederalRegister: async (link) => {
    assert.equal(link.citation, "91 FR 77502");
    return { error: "not found" };
  },
  readFederalRegisterText: async () => {
    throw new Error("text should not be read when lookup fails");
  },
};
const resolved = await resolvePublishedAmendments(part15Links, sources, {
  title: 12,
  part: "15",
});
assert.match(resolved, /Pandex amendment text/);
assert.match(resolved, new RegExp(occRule.title));
assert.match(resolved, /was not loaded: not found/);
assert.match(resolved, /Link to an amendment published at 91 FR 77502/);

assert.equal(
  stripFederalRegisterMarkup("<p>Hello&nbsp;<b>FR</b></p>").includes("Hello"),
  true,
);
assert.equal(
  stripFederalRegisterMarkup("<p>Hello <b>FR</b></p>").includes("<b>"),
  false,
);
assert.equal(
  stripFederalRegisterMarkup(
    "Final Rule\n\u0000\u0000Federal Register / Vol. 91",
  ),
  "Final Rule\nFederal Register / Vol. 91",
);

const reserveQuery = "payment stablecoin issuer reserve requirements";
const reserveHits = [
  {
    title: "5910. Insolvency",
    path: "12 BANKS › 56 PAYMENT STABLECOINS › 5910 Insolvency",
    text: "insolvency of a payment stablecoin issuer",
    element: "art_5910",
  },
  {
    title: "5909. Custody",
    path: "12 BANKS › 56 PAYMENT STABLECOINS › 5909 Custody",
    text: "custody of payment stablecoin issuer assets",
    element: "art_5909",
  },
  {
    title: "5903. Reserve requirements",
    path: "12 BANKS › 56 PAYMENT STABLECOINS › 5903 Reserves",
    text: "A permitted payment stablecoin issuer shall maintain reserves.",
    element: "art_5903",
  },
  {
    title: "Amendment Note",
    path: "15 COMMERCE › Amendment Note",
    text: "payment stablecoin issuer reserve requirements were amended",
    element: "note-15",
  },
  {
    title: "Editorial Note",
    path: "7 AGRICULTURE › Editorial Note",
    text: "see payment stablecoin issuer reserve requirements",
    element: "note-7",
  },
  {
    title: "Amendment Note",
    path: "11 BANKRUPTCY › Amendment Note",
    text: "payment stablecoin issuer reserve requirements",
    element: "note-11",
  },
];
const ranked = rankSearchHits(reserveQuery, reserveHits, 10);
assert.equal(ranked.length, reserveHits.length);
assert.equal(ranked[0].element, "art_5903");
const rankedIds = ranked.map((hit) => hit.element);
assert.ok(rankedIds.indexOf("art_5903") < rankedIds.indexOf("art_5910"));
assert.ok(rankedIds.indexOf("art_5903") < rankedIds.indexOf("art_5909"));
assert.ok(rankedIds.indexOf("art_5903") < rankedIds.indexOf("note-15"));
assert.ok(rankedIds.indexOf("art_5903") < rankedIds.indexOf("note-7"));
assert.ok(rankedIds.indexOf("art_5903") < rankedIds.indexOf("note-11"));
assert.ok(rankedIds.indexOf("note-15") > rankedIds.indexOf("art_5909"));

const noSignal = [
  { title: "Alpha", path: "one", text: "zzz", element: "a" },
  { title: "Beta", path: "two", text: "yyy", element: "b" },
  { title: "Gamma", path: "three", text: "xxx", element: "c" },
];
assert.deepEqual(
  rankSearchHits(reserveQuery, noSignal, 10).map((hit) => hit.element),
  ["a", "b", "c"],
);
assert.deepEqual(
  rankSearchHits(
    "the of and",
    [
      {
        title: "The reserves",
        path: "of payment",
        text: "and",
        element: "first",
      },
      { title: "Other", path: "path", text: "text", element: "second" },
    ],
    10,
  ).map((hit) => hit.element),
  ["first", "second"],
);
assert.equal(
  rankSearchHits(
    "amendment note",
    [
      { title: "Reserves", path: "5903", text: "issuer", element: "section" },
      {
        title: "Amendment Note",
        path: "15 Amendment Note",
        text: "see reserves",
        element: "note",
      },
    ],
    2,
  )[0].element,
  "note",
);

assert.equal(
  citationCoverageNote(5, 23, 10),
  "Showing 5 of 23. Further rows were not returned in this response.",
);
assert.equal(citationCoverageNote(10, 23, 10), "Showing 10 of 23.");
assert.equal(citationCoverageNote(10, 10, 10), null);
assert.equal(
  citationNextOffset("Lines 1–5 of 23; the next ones: offset=5.", undefined),
  5,
);
assert.equal(citationNextOffset("offset=5", undefined, 5), undefined);
assert.equal(citationNextOffset(undefined, 10, 5), 10);
assert.equal(citationNextOffset("the next ones: offset=5.", 0), 5);

const liveReserveOrder = rankSearchHits(
  reserveQuery,
  [
    {
      title: "Title 12",
      path: "5910 Treatment of payment stablecoin issuers in insolvency proceedings",
      text: "proceeding of a permitted payment stablecoin issuer",
      element: "art_5910",
    },
    {
      title: "Title 12",
      path: "5909 Custody of payment stablecoin reserve and collateral",
      text: "payment stablecoin reserves of a permitted payment stablecoin issuer",
      element: "art_5909",
    },
    {
      title: "Title 11",
      path: "11 BANKRUPTCY",
      text: "payment stablecoin reserves required under the GENIUS Act were amended",
      element: "txt_u51",
    },
  ],
  3,
);
assert.equal(liveReserveOrder[0].element, "art_5909");
assert.equal(liveReserveOrder[2].element, "txt_u51");

assert.equal(elementStaysOn("art_5903", "art_5903"), true);
assert.equal(elementStaysOn("art_5903_note", "art_5903"), true);
assert.equal(elementStaysOn("art_5904", "art_5903"), false);
assert.equal(elementStaysOn("ednote_1", "art_5903"), true);
const sliced = takeElementsForSection(
  [
    { element: "art_5903", label: "5903", text: "reserves" },
    { element: "art_5904", label: "5904", text: "subsidiaries" },
  ],
  "art_5903",
);
assert.equal(sliced.leftSection, true);
assert.equal(sliced.elements.length, 1);
assert.equal(
  visibleDocumentNote(
    "Cut after a whole paragraph. Read on with `from`.",
    false,
  ),
  null,
);
assert.match(
  visibleDocumentNote("No day this text came into force is held.", false) || "",
  /into force/,
);

assert.equal(
  govinfoFederalRegisterHtml("2026-10-23", "2026-21706"),
  "https://www.govinfo.gov/content/pkg/FR-2026-10-23/html/2026-21706.htm",
);
assert.equal(
  isBlockedRegisterText(
    "Federal Register :: Request Access potentially automated CAPTCHA",
  ),
  true,
);
assert.equal(isBlockedRegisterText("payment stablecoin reserves"), false);

const occDoc = `${"Background ".repeat(400)}
PART 15--PAYMENT STABLECOINS
Sec.
15.11 Reserve assets.

PART 15--PAYMENT STABLECOINS
Sec. 15.1 Purpose and scope.
(a) Purpose. This part implements the Act.
Sec. 15.11 Reserve assets.
(a) Reserve requirements. A permitted payment stablecoin issuer must maintain identifiable reserves.
Sec. 15.12 Redemption.
(a) Redemption timeline. Redeem on demand. See Sec. 15.11 or other assets.
PART 19--RULES OF PRACTICE
`;
const partRule = extractPartRuleText(occDoc, "15");
assert.ok(partRule);
assert.match(partRule.text, /Sec\. 15\.11 Reserve assets/);
assert.equal(partRule.text.includes("Background Background"), false);
const reserve = extractSectionRuleText(partRule.text, "15.11");
assert.ok(reserve);
assert.match(reserve, /identifiable reserves/);
assert.equal(reserve.includes("Redemption timeline"), false);

const redesignation =
  "PART 15--[REDESIGNATED AS PART 49]\nThe OCC redesignates part 15 as part 49.\n";
assert.equal(detectPartRedesignation(redesignation, "15")?.toPart, "49");
assert.equal(extractPartRuleText(redesignation, "15"), null);

const beforeOcc = composePartAsOf({
  part: "15",
  asOf: "2027-01-10",
  currentText: "PART 15 FINANCIAL DATA TRANSPARENCY",
  amendments: [
    {
      citation: "91 FR 77501",
      effectiveDate: "2027-01-04",
      loaded: true,
      text: redesignation,
    },
    {
      citation: "91 FR 67000",
      effectiveDate: "2027-01-18",
      loaded: true,
      text: occDoc,
    },
  ],
});
assert.equal(beforeOcc.mode, "redesignated");
assert.equal(beforeOcc.text, "");
assert.match(beforeOcc.later.join(" "), /91 FR 67000/);

const onOcc = composePartAsOf({
  part: "15",
  section: "15.11",
  asOf: "2027-01-18",
  currentText: "old",
  amendments: [
    {
      citation: "91 FR 77501",
      effectiveDate: "2027-01-04",
      loaded: true,
      text: redesignation,
    },
    {
      citation: "91 FR 67000",
      effectiveDate: "2027-01-18",
      loaded: true,
      text: occDoc,
    },
  ],
});
assert.equal(onOcc.mode, "replaced");
assert.match(onOcc.text, /identifiable reserves/);
assert.equal(onOcc.text.includes("Redemption timeline"), false);

const past = resolveCfrAsOf("2010-01-01", "2026-12-11");
assert.equal("message" in past, true);
const future = resolveCfrAsOf("2027-01-18", "2026-12-11");
assert.equal("future" in future && future.future, "2027-01-18");
assert.deepEqual(resolveCfrAsOf("2026-12-11", "2026-12-11"), {});

const ruleBlock = formatPublishedAmendments([
  {
    link: {
      volume: 91,
      page: 67175,
      citation: "91 FR 67175",
      published: "Oct. 23, 2026",
      publishedIso: "2026-10-23",
      raw: "Link to an amendment published at 91 FR 67175, Oct. 23, 2026",
    },
    loaded: true,
    codifiedRule: true,
    effectiveDate: "2027-01-18",
    text: partRule.text,
  },
]);
assert.match(ruleBlock, /Preamble omitted/);
assert.match(ruleBlock, /Reserve assets/);
assert.equal(ruleBlock.includes("Background Background"), false);

console.log("pandex unit tests passed");
