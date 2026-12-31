const DEFAULT_MODEL = "gemini-3.6-flash";
const DEFAULT_FALLBACK = "gemini-3.5-flash-lite";
const RETRY_DELAY_MS = 1000;
const TIMEOUT_MS = 30000;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Ask Gemini, and cope with Google being busy. Both models get the same prompt
 * and the same limits, so every safety instruction applies to both.
 *  - 500/503 (overloaded): one retry, because failed calls can use up quota too
 *  - then, or on 429 (limit reached), 404 (model retired) or a timeout: the fallback model
 *  - anything else, such as a bad key: fail straight away
 * Returns the reply text.
 */
const generateText = async (genAI, prompt, generationConfig, delay = RETRY_DELAY_MS) => {
  const main = process.env.GEMINI_MODEL || DEFAULT_MODEL;
  const fallback = process.env.GEMINI_FALLBACK_MODEL || DEFAULT_FALLBACK;
  const ask = (model) =>
    genAI
      .getGenerativeModel({ model, generationConfig }, { timeout: TIMEOUT_MS })
      .generateContent(prompt);
  const isBusy = (err) => [500, 503].includes(err.status);
  const canFallBack = (err) =>
    isBusy(err) || [404, 429].includes(err.status) || err.name === "AbortError" || /aborted/i.test(err.message);

  let result;
  try {
    try {
      result = await ask(main);
    } catch (err) {
      if (!isBusy(err)) throw err;
      await wait(delay);
      result = await ask(main);
    }
  } catch (err) {
    if (!canFallBack(err) || fallback === main) throw err;
    console.warn(`${main} is unavailable (${err.status || "timeout"}), using ${fallback}`);
    result = await ask(fallback);
  }
  return result.response.text();
};

module.exports = { generateText };
