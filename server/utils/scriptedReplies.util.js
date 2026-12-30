// General information shown only when the AI is unavailable. The emergency check always runs first.
// ponytail: word lists, not understanding. Anything unclear returns null and the app says it can't answer.
const TOPICS = [
  [/\b(blood pressure|bp)\b/, "A healthy blood pressure is typically around 120/80 mmHg. However, this can vary by age and individual health conditions. If you're concerned about your blood pressure, I recommend consulting with your healthcare provider for personalized advice."],
  [/\b(sleep|sleeping|insomnia)\b/, "Most adults need 7-9 hours of quality sleep per night. Good sleep hygiene includes maintaining a consistent sleep schedule, creating a comfortable sleep environment, and avoiding screens before bedtime. If you're having persistent sleep issues, please consult your doctor."],
  [/\b(heart rate|pulse)\b/, "A normal resting heart rate for adults ranges from 60-100 beats per minute. Athletes might have lower rates. Your heart rate can be affected by fitness level, stress, medications, and health conditions."],
  [/\b(diabetes|blood sugar)\b/, "Managing diabetes involves monitoring blood sugar levels regularly, following a balanced diet, staying physically active, taking medications as prescribed, and working closely with your healthcare team. If you have specific concerns about diabetes management, please consult your doctor."],
  [/\b(exercise|exercises|workout|workouts|fitness)\b/, "The CDC recommends at least 150 minutes of moderate-intensity aerobic activity or 75 minutes of vigorous-intensity activity per week, plus muscle-strengthening activities on 2 or more days. Always consult your doctor before starting a new exercise program."],
  [/\b(water|hydration)\b/, "A general guideline is to drink about 8 glasses (64 ounces) of water per day, but individual needs vary based on activity level, climate, and health conditions. A good indicator is the color of your urine - it should be pale yellow."],
  [/\b(weight|diet)\b/, "Healthy weight management involves a balanced diet, regular physical activity, adequate sleep, and stress management. Sustainable weight loss is typically 1-2 pounds per week. For personalized advice, consult with a healthcare provider or registered dietitian."],
];

const GREETING = /^\s*(hi|hello|hey)( there| medxi)?[\s!.,]*$/;

// Someone describing symptoms, medicines or a reading needs a real answer, not a general one
const PERSONAL =
  /\b(i feel|feeling|i have|i've|i'm|i am|my|he|she|his|her|pains?|hurts?|hurting|dizzy|faint(ed|ing)?|numb|weak|sick|vomit\w*|fever|bleed\w*|blood in|swollen|pregnan\w*|pills?|tablets?|dose|medications?|medicines?|insulin|starv\w*|stop eating|not eating|purg\w*)\b|\d{2,}/;

const NOTE =
  "\n\n*The AI assistant is unavailable right now, so this is general information, not an answer about you. If you feel unwell, contact a doctor or your local emergency number.*";

const waterProgress = (metricsContext) => {
  const match = metricsContext?.match(/Water intake: ([\d.]+) (\S+) \/ ([\d.]+) \S+ goal \((\d+)%\)/);
  if (!match) return null;
  const [, intake, unit, goal, pct] = match;
  return parseInt(pct) >= 100
    ? `**Great job!** You've already hit your hydration goal: **${intake} ${unit}** drunk today.`
    : `You've had **${intake} ${unit}** of water today, which is **${pct}%** of your ~${goal} mL daily goal.`;
};

const getScriptedReply = (message, metricsContext) => {
  const text = message.toLowerCase().replace(/[‘’]/g, "'");
  if (GREETING.test(text))
    return "Hello! I'm your MEDXI Health Assistant. The AI is unavailable right now, so I can only share general information on sleep, blood pressure, heart rate, diabetes, exercise, water and weight.";
  if (/\bhow much water have i\b/.test(text)) {
    const progress = waterProgress(metricsContext);
    return progress && progress + NOTE;
  }
  if (PERSONAL.test(text)) return null;
  const topics = TOPICS.filter(([pattern]) => pattern.test(text));
  return topics.length === 1 ? topics[0][1] + NOTE : null;
};

module.exports = { getScriptedReply };
