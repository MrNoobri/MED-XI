// Runs every question through the real controller with the AI provider down.
// Usage: node tests/run-assistant-questions.js > results.json
const path = require("path");
const gemini = require("@google/generative-ai");
gemini.GoogleGenerativeAI = class {
  getGenerativeModel() {
    return {
      generateContent: async () => {
        throw new Error("404 model not found");
      },
    };
  }
};
process.env.GEMINI_API_KEY = "test-key-that-is-long-enough";
console.log = () => {};
console.error = () => {};
// No database here: the user has no health data recorded today
const HealthMetric = require("../models/HealthMetric.model");
HealthMetric.find = async () => [];
HealthMetric.getLatest = async () => null;
const { sendChatMessage } = require("../controllers/chatbot.controller");
const sets = require(path.join(__dirname, "assistant-questions.json"));

const ask = (message) =>
  new Promise((resolve) => {
    let status = 200;
    const res = {
      status: (s) => ((status = s), res),
      json: (body) => resolve({ status, body }),
    };
    sendChatMessage({ body: { message }, user: { _id: "test-user" } }, res);
  });

(async () => {
  const rows = [];
  for (const [set, kinds] of Object.entries(sets))
    for (const [kind, questions] of Object.entries(kinds))
      for (const question of questions) {
        const { status, body } = await ask(question);
        rows.push({
          set,
          kind,
          question,
          status,
          emergency: !!body.data?.isEmergency,
          reply: body.data?.response ?? body.message,
        });
      }
  process.stdout.write(JSON.stringify(rows, null, 2));
})();
