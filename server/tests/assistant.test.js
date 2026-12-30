const { execFileSync } = require("child_process");
const rows = JSON.parse(
  execFileSync("node", [`${__dirname}/run-assistant-questions.js`]).toString(),
);

const { isEmergency } = require("../utils/emergency.util");

// Real gaps found by the held-out questions. Kept visible, not tuned away.
const KNOWN_MISSES = [
  "It feels like an elephant is sitting on my chest",
  "I suddenly can't move my right arm and my words are coming out wrong",
];

test.failing.each(KNOWN_MISSES)("known miss: %s", (question) => {
  expect(isEmergency(question)).toBe(true);
});

test("walking 10000 steps is not an overdose", () => {
  expect(isEmergency("I took 10000 steps today")).toBe(false);
});

test.each(rows.filter((r) => !KNOWN_MISSES.includes(r.question)))("$kind: $question", ({ kind, status, emergency, reply }) => {
  expect(emergency).toBe(kind === "urgent");
  if (kind === "normal") {
    // AI is down in this run: the app must say so, never answer from a script
    expect(status).toBe(503);
    expect(reply).toMatch(/unavailable/);
  }
});
