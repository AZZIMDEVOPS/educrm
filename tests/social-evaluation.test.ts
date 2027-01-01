import test from "node:test";
import assert from "node:assert/strict";
import { evaluateSocialItem } from "../src/lib/social-evaluation";

const GRADES = ["Playgroup", "Reception", "PP1", "PP2", "Grade 1", "Grade 4", "Grade 7", "Grade 10"].map(
  (name) => ({ id: name.toLowerCase().replace(" ", "-"), name })
);
const evaluate = (text: string, kind: "comment" | "message" | "lead_form" = "comment") =>
  evaluateSocialItem({ text, kind, grades: GRADES });

test("clear admissions questions count as leads, in English and Kiswahili", () => {
  for (const text of [
    "How much is PP1?",
    "Fees please",
    "Hello, do you have vacancies in Grade 4 for January?",
    "My son wants to join grade 7 next year",
    "Kindly share the fee structure",
    "Am interested, grade 10",
    "Is admission still open?",
    "Naomba kujua karo ya PP2",
    "Mko na nafasi ya Grade 1? Mtoto wangu yuko tayari",
    "I would like to book a tour of the school, my daughter is 4",
  ]) {
    const r = evaluate(text);
    assert.equal(r.decision, "lead", `${text} -> ${r.score} ${JSON.stringify(r.reasons)}`);
  }
});

test("praise, greetings and tags are not leads", () => {
  for (const text of [
    "Congratulations to the winners!",
    "🔥🔥🔥",
    "@jane.wanjiku look at this",
    "Best school in Nairobi",
    "Amen",
    "Beautiful kids, well done teachers",
    "",
  ]) {
    assert.equal(evaluate(text).decision, "not_lead", text);
  }
});

test("job seekers, sellers and former students are not leads even when they use admissions words", () => {
  for (const text of [
    "Any vacancies for teachers? I can send my CV",
    "I am a qualified English teacher, are you hiring?",
    "Do you have internship chances please? 0712345678",
    "Get a quick loan today, apply now! 0712 345 678",
    "Nafasi za kazi ziko? Naomba namba",
    "Class of 2009, I went here. Good memories",
  ]) {
    const r = evaluate(text);
    assert.equal(r.decision, "not_lead", `${text} -> ${r.score} ${JSON.stringify(r.reasons)}`);
  }
});

test("unclear items go to a person", () => {
  for (const text of ["Your fees are too high", "Where is the school located?", "0712 345 678", "Grade 4"]) {
    const r = evaluate(text);
    assert.equal(r.decision, "review", `${text} -> ${r.score} ${JSON.stringify(r.reasons)}`);
  }
});

test("a lead form is always a lead", () => {
  assert.equal(evaluate("full name: Ann Wairimu", "lead_form").decision, "lead");
});

test("phone, email and grade are picked out, but never the school's own", () => {
  const r = evaluate("Fees for grade 4? Call 0712 345 678 or Ann.W@example.com");
  assert.equal(r.detected.phone, "+254712345678");
  assert.equal(r.detected.email, "ann.w@example.com");
  assert.equal(r.detected.gradeName, "Grade 4");

  const own = evaluate("I called 0702 090 213 and wrote to info@moieducentre.ac.ke about fees");
  assert.equal(own.detected.phone, undefined);
  assert.equal(own.detected.email, undefined);
});

test("a grade is only filled in when one grade is certain", () => {
  assert.equal(evaluate("Fees for grade 1 and grade 4?").detected.gradeId, undefined);
  assert.equal(evaluate("Fees for grade 1 and 4?").detected.gradeId, undefined);
  assert.equal(evaluate("Fees for Grade 10?").detected.gradeName, "Grade 10");
  assert.equal(evaluate("I asked at the reception about fees").detected.gradeId, undefined);
  assert.equal(evaluate("Joining reception class, how much?").detected.gradeName, "Reception");
  assert.equal(evaluate("G7 fees?").detected.gradeName, "Grade 7");
});

test("every score comes with its reasons", () => {
  const r = evaluate("How much is PP1?");
  assert.deepEqual(
    r.reasons.map((x) => x.label),
    ["Asks about fees", "Names a grade", "Asks a question"]
  );
  assert.equal(r.score, r.reasons.reduce((s, x) => s + x.points, 0));
});
