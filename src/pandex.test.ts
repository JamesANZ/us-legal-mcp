import assert from "node:assert/strict";
import {
  cfrLocator,
  cfrPointInTimeMessage,
  getCfrText,
  getUsCodeCitations,
  getUsCodeSection,
  missingPandexKeyMessage,
  parseUsCodeCitation,
  searchCfr,
  searchUsCode,
  usCodeLocator,
  usCodePointInTimeMessage,
} from "./pandex.js";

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

if (previousKey === undefined) delete process.env.PANDEX_API_KEY;
else process.env.PANDEX_API_KEY = previousKey;

console.log("pandex unit tests passed");
