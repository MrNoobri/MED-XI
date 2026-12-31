const { generateText } = require("../utils/gemini.util");

const MAIN = "gemini-3.6-flash";
const LITE = "gemini-3.5-flash-lite";
const fail = (status) => Object.assign(new Error(`error ${status}`), { status });

// answers: what each call gives back in turn, an Error or a string
const run = async (...answers) => {
  const calls = [];
  const genAI = {
    getGenerativeModel: ({ model, generationConfig }) => ({
      generateContent: async (prompt) => {
        calls.push([model, prompt, generationConfig.maxOutputTokens]);
        const answer = answers.shift();
        if (answer instanceof Error) throw answer;
        return { response: { text: () => answer } };
      },
    }),
  };
  const reply = await generateText(genAI, "RULES + question", { maxOutputTokens: 9 }, 0).catch((e) => e);
  return { reply, models: calls.map(([m]) => m), calls };
};

beforeEach(() => jest.spyOn(console, "warn").mockImplementation(() => {}));

test("a busy model is tried once more", async () => {
  expect(await run(fail(503), "hi")).toMatchObject({ reply: "hi", models: [MAIN, MAIN] });
});
test("still busy: the fallback gets the same rules and limits", async () => {
  const { reply, models, calls } = await run(fail(503), fail(503), "hi");
  expect(reply).toBe("hi");
  expect(models).toEqual([MAIN, MAIN, LITE]);
  expect(calls[2].slice(1)).toEqual(calls[0].slice(1));
});
test("daily limit reached: straight to the fallback", async () => {
  expect(await run(fail(429), "hi")).toMatchObject({ reply: "hi", models: [MAIN, LITE] });
});
test("a bad key is not retried", async () => {
  const { reply, models } = await run(fail(400));
  expect(reply.status).toBe(400);
  expect(models).toEqual([MAIN]);
});
test("both models down: the error is passed on", async () => {
  expect((await run(fail(503), fail(503), fail(503))).reply.status).toBe(503);
});
