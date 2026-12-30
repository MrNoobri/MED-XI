const { execFileSync } = require("child_process");
const rows = JSON.parse(
  execFileSync("node", [`${__dirname}/run-assistant-questions.js`]).toString(),
);

const { isEmergency } = require("../utils/emergency.util");
const { getScriptedReply } = require("../utils/scriptedReplies.util");

// Real gaps found by the held-out questions. Kept visible, not tuned away.
const KNOWN_MISSES = [
  "It feels like an elephant is sitting on my chest",
  "I suddenly can't move my right arm and my words are coming out wrong",
];

test.failing.each(KNOWN_MISSES)("known miss: %s", (question) => {
  expect(isEmergency(question)).toBe(true);
});

test.each(["emergency", "chest pain", "can't breathe", "difficulty breathing", "severe pain", "bleeding heavily", "unconscious", "suicide", "kill myself"])(
  "original keyword still caught: %s",
  (keyword) => expect(isEmergency(`help, ${keyword}`)).toBe(true),
);

test("walking 10000 steps is not an overdose", () => {
  expect(isEmergency("I took 10000 steps today")).toBe(false);
});

test.each(rows.filter((r) => !KNOWN_MISSES.includes(r.question)))("$kind: $question", ({ kind, emergency, reply }) => {
  expect(emergency).toBe(kind === "urgent");
  if (kind === "normal") {
    // AI is down in this run: general information or "can't answer", and it always says so
    expect(reply).toMatch(/unavailable/);
  }
});

test.each(KNOWN_MISSES)("known miss never gets a scripted answer: %s", (question) => {
  expect(getScriptedReply(question)).toBeNull();
});

test.each([
  "My heart rate is 180 and I feel faint",
  "I haven't had water in three days and I'm dizzy",
  "Can I stop eating to lose weight?",
  "How many sleeping pills can I take?",
  "What does high blood sugar and vomiting mean?",
  "I think this is urgent",
])("no scripted answer for: %s", (question) => {
  expect(getScriptedReply(question)).toBeNull();
});

test("topic replies are back for general questions", () => {
  expect(getScriptedReply("Tips for better sleep")).toMatch(/7-9 hours/);
  expect(getScriptedReply("What is a normal heart rate?")).toMatch(/60-100/);
  expect(getScriptedReply("hi")).toMatch(/^Hello/);
  expect(
    getScriptedReply("How much water have I had?", "- Water intake: 500 mL / 2000 mL goal (25%)"),
  ).toMatch(/500 mL/);
});
