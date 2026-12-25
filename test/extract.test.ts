import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { verifyAgainstSource } from "../src/ai.js";
import { extract, linkKey, normalizeText, parseDate, similarity } from "../src/extract.js";
import { ARABIC } from "./fixtures.js";

describe("extraction", () => {
  it("reads an Arabic scholarship", () => {
    const o = extract(ARABIC);
    assert.equal(o.isOpportunity, true);
    assert.equal(o.category, "scholarship");
    assert.equal(o.title, "منحة الحكومة التركية لدراسة البكالوريوس");
    assert.equal(o.organization, "رئاسة أتراك المهجر");
    assert.equal(o.deadline, "2027-02-20");
    assert.equal(o.ages, "17-21");
    assert.equal(o.fundingType, "fully_funded");
    assert.ok(o.countries.includes("Egypt") && o.countries.includes("All countries"));
    assert.deepEqual(o.links, ["https://example.org/turkey-scholarship"]);
  });
  it("reads an English competition and leaves missing fields empty", () => {
    const o = extract("Global Youth Hackathon\nRegister your team now.\nDeadline: March 5\nhttps://example.org/hack");
    assert.equal(o.category, "competition");
    assert.equal(o.deadline, null, "no year in the post, so no calendar date");
    assert.match(o.deadlineText!, /March 5/);
    assert.equal(o.organization, null);
    assert.equal(o.funding, null);
    assert.equal(o.ages, null);
  });
  it("ignores chatter", () => assert.equal(extract("صباح الخير يا جماعة، عاملين إيه النهارده؟").isOpportunity, false));
  it("parses only unambiguous dates", () => {
    assert.equal(parseDate("31/1/2027"), "2027-01-31");
    assert.equal(parseDate("31 February 2027"), null);
    assert.equal(parseDate("Jan 9, 2027"), "2027-01-09");
  });
  it("compares Arabic spelling variants and tracking links", () => {
    assert.ok(similarity(normalizeText("منحة أكاديمية كاملة للطلاب العرب"), normalizeText("منحه اكاديميه كامله للطلاب العرب!!")) === 1);
    assert.equal(linkKey("https://www.example.org/a/?utm_source=x"), "example.org/a");
    assert.equal(linkKey("https://example.org/"), null);
  });
  it("drops AI output the post does not support", () => {
    const text = "Robotics competition. Apply by 2 May 2027 https://example.org/r";
    const out = verifyAgainstSource(
      { deadlineQuote: "Apply by 9 June 2027", organization: "MIT", organizationQuote: "by MIT", links: ["https://evil.example"], category: "nonsense" },
      text,
      extract(text),
    );
    assert.equal(out.deadline, "2027-05-02");
    assert.equal(out.organization, null);
    assert.deepEqual(out.links, ["https://example.org/r"]);
    assert.equal(out.category, "competition");
  });
});
