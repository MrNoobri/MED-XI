// ponytail: phrase patterns, not a triage tool. They will miss unusual wording;
// the system prompt is the second layer. Swap for a tested classifier if real users rely on this.
const EMERGENCY_PATTERNS = [
  // MEDXI's original keyword list, kept whole. Only "emergency contact(s)" is let through.
  /\bemergency\b(?! contacts?\b)/,
  /chest pain|can't breathe|difficulty breathing|severe pain|bleeding heavily|unconscious|suicide|kill myself/,
  // Chest pain or pressure
  /\bchest\b.{0,25}\b(pain|hurt(s|ing)?|tight(ness)?|pressure|crushing)\b/,
  /\b(pain|tight(ness)?|pressure|crushing)\b.{0,25}\bchest\b/,
  /\bheart attack\b.{0,20}\b(now|right now)\b|\bhaving a heart attack\b/,
  // Breathing
  /\b(can'?t|cannot|can not|unable to|struggling to|hard to|trouble|difficulty)\b.{0,12}\bbreath(e|ing)?\b/,
  /\b(gasping|choking)\b/,
  // Stroke
  /\b(face|mouth)\b.{0,15}\bdroop(s|ing|y)?\b|\bslurr(ed|ing)\b/,
  /\bhaving a stroke\b/,
  // Collapse and seizure
  /\b(unconscious|unresponsive|passed out|collapsed)\b|\b(won'?t|not) wak(e|ing) up\b/,
  /\bhaving a (seizure|fit)\b/,
  // Bleeding
  /\bbleeding\b.{0,20}\b(heavily|won'?t stop|badly|a lot)\b|\b(cough|throw|vomit)ing up blood\b/,
  // Overdose
  /\boverdos(e|ed|ing)\b|\b(took|taken|swallowed)\b.{0,20}\b(\d{2,}|bottle|too many)\b.{0,25}\b(pills?|tablets?|capsules?)\b/,
  // Severe allergic reaction
  /\b(throat|tongue)\b.{0,15}\b(swelling|swollen|closing)\b/,
  // Self-harm
  /\bsuicid(e|al)\b|\b(kill|hurt|harm)(ing)? myself\b|\bend(ing)? my life\b|\bwant to die\b|\bdon'?t want to (live|be alive)\b/,
];

const isEmergency = (message) => {
  const text = message.toLowerCase().replace(/[‘’]/g, "'");
  return EMERGENCY_PATTERNS.some((pattern) => pattern.test(text));
};

module.exports = { isEmergency };
