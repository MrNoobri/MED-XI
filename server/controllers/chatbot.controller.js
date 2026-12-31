const { GoogleGenerativeAI } = require("@google/generative-ai");
const HealthMetric = require("../models/HealthMetric.model");
const { buildRecordsContext } = require("../utils/chatRecords.util");
const { isEmergency } = require("../utils/emergency.util");
const { getScriptedReply } = require("../utils/scriptedReplies.util");
const { generateText } = require("../utils/gemini.util");

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
// Overuse limits: what one request may send to and get back from Gemini
const MAX_MESSAGE_LENGTH = 1000;
const MAX_HISTORY_LENGTH = 2000;
const MAX_OUTPUT_TOKENS = 4096;
const genAI = GEMINI_API_KEY ? new GoogleGenerativeAI(GEMINI_API_KEY) : null;

const SYSTEM_PROMPT = `You are MEDXI Health Assistant, a helpful and knowledgeable AI health companion. You provide practical health information, wellness guidance, and lifestyle recommendations.

YOUR ROLE:
- Provide helpful, actionable health and wellness advice
- Share general health information and lifestyle tips
- Explain health concepts in simple, clear language
- Suggest healthy habits, diets, and exercise routines
- Help users understand general health metrics
- Be supportive, friendly, and encouraging

EXAMPLES OF WHAT YOU CAN HELP WITH:
- "Give me a healthy diet" → Provide a sample healthy eating plan with examples
- "How can I sleep better?" → Share sleep hygiene tips and routines
- "What exercises should I do?" → Suggest workout routines for different goals
- "How much water should I drink?" → Explain hydration guidelines
- "Tips for managing stress?" → Share stress management techniques

IMPORTANT DISCLAIMERS (mention when relevant, but be helpful first):
- For specific medical conditions or symptoms, recommend seeing a healthcare provider
- You cannot diagnose conditions or prescribe medications
- For interpreting personal test results, suggest consulting their doctor

EMERGENCY PROTOCOL:
If someone mentions: chest pain, difficulty breathing, severe bleeding, unconscious, suicide - immediately tell them to call 911 or go to ER.

TONE: Helpful, practical, and supportive. Give specific, actionable advice. Be conversational and friendly. Don't be overly cautious - if someone asks for a healthy diet, give them one!

RESPONSE FORMAT:
- Use **bold** for key terms, values, and important points
- Use bullet points (- item) or numbered lists for multi-step advice
- Use ## for section headings when the response has distinct sections
- Keep responses concise — avoid unnecessary filler text
- When the user has health data available, always reference their actual numbers in your response

USING THEIR MEDICATIONS AND APPOINTMENTS:
- Use these records only when they are relevant to the question
- You may tell the user what is recorded, such as a dose, a time or their next appointment
- Never tell them to start, stop, skip, double or change a medicine or dose. Send those questions to their doctor or pharmacist
- Never say that medicines are safe to take together. Suggest asking a pharmacist
- The records can be incomplete, so do not treat them as everything the user takes`;

/**
 * Fetch today's health metrics for a user and build a context string for the AI.
 */
const buildMetricsContext = async (userId, userGoals = {}) => {
  try {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const endOfDay = new Date();
    endOfDay.setHours(23, 59, 59, 999);

    const goals = {
      steps: userGoals.steps || 10000,
      calories: userGoals.calories || 2000,
      sleep: userGoals.sleep || 8,
      waterIntake: 2000, // mL — no user-defined goal yet
    };

    const metrics = {};
    const oldReadings = [];

    // Summable metrics (sum all entries today)
    for (const type of ["steps", "calories", "waterIntake", "sleep", "distance"]) {
      const records = await HealthMetric.find({
        userId,
        metricType: type,
        timestamp: { $gte: startOfDay, $lte: endOfDay },
      });
      if (records.length > 0) {
        const total = records.reduce((sum, r) => sum + (Number(r.value) || 0), 0);
        metrics[type] = {
          value: Math.round(total * 100) / 100,
          unit: records[0].unit || "",
        };
      }
    }

    // Latest-value metrics
    for (const type of ["heartRate", "bloodPressure", "bloodGlucose", "weight", "oxygenSaturation", "temperature"]) {
      const latest = await HealthMetric.getLatest(userId, type);
      if (latest) {
        metrics[type] = { value: latest.value, unit: latest.unit || "" };
        // These can be weeks old, so say when they are not from today
        if (latest.timestamp < startOfDay) {
          oldReadings.push(`${type} (${latest.timestamp.toDateString()})`);
        }
      }
    }

    if (Object.keys(metrics).length === 0) return null;

    const today = new Date().toDateString();
    const lines = [`User's health data for today (${today}):`];

    if (metrics.steps) {
      const pct = Math.round((metrics.steps.value / goals.steps) * 100);
      lines.push(`- Steps: ${metrics.steps.value} / ${goals.steps} (${pct}% of goal)`);
    }
    if (metrics.waterIntake) {
      const pct = Math.round((metrics.waterIntake.value / goals.waterIntake) * 100);
      lines.push(`- Water intake: ${metrics.waterIntake.value} ${metrics.waterIntake.unit || "mL"} / ${goals.waterIntake} mL goal (${pct}%)`);
    }
    if (metrics.sleep) {
      lines.push(`- Sleep: ${metrics.sleep.value} ${metrics.sleep.unit || "hrs"} (goal: ${goals.sleep} hrs)`);
    }
    if (metrics.calories) {
      lines.push(`- Calories: ${metrics.calories.value} kcal (goal: ${goals.calories} kcal)`);
    }
    if (metrics.distance) {
      lines.push(`- Distance: ${metrics.distance.value} ${metrics.distance.unit || "km"}`);
    }
    if (metrics.heartRate) {
      lines.push(`- Heart rate: ${metrics.heartRate.value} ${metrics.heartRate.unit || "bpm"}`);
    }
    if (metrics.bloodPressure) {
      const bp = metrics.bloodPressure.value;
      const bpStr = typeof bp === "object" ? `${bp.systolic}/${bp.diastolic}` : bp;
      lines.push(`- Blood pressure: ${bpStr} ${metrics.bloodPressure.unit || "mmHg"}`);
    }
    if (metrics.bloodGlucose) {
      lines.push(`- Blood glucose: ${metrics.bloodGlucose.value} ${metrics.bloodGlucose.unit || "mg/dL"}`);
    }
    if (metrics.weight) {
      lines.push(`- Weight: ${metrics.weight.value} ${metrics.weight.unit || "kg"}`);
    }
    if (metrics.oxygenSaturation) {
      lines.push(`- Oxygen saturation: ${metrics.oxygenSaturation.value}%`);
    }
    if (metrics.temperature) {
      lines.push(`- Temperature: ${metrics.temperature.value} ${metrics.temperature.unit || "°C"}`);
    }

    if (oldReadings.length > 0) {
      lines.push(
        `NOT from today, last recorded on the date shown. Say the date if you mention them: ${oldReadings.join(", ")}`,
      );
    }

    return lines.join("\n");
  } catch (err) {
    console.error("Failed to build metrics context:", err.message);
    return null;
  }
};

/**
 * Send message to Gemini AI
 */
const sendChatMessage = async (req, res) => {
  try {
    const { message, conversationHistory, timeZone } = req.body || {};

    if (typeof message !== "string" || !message.trim()) {
      return res.status(400).json({
        success: false,
        message: "Message is required",
      });
    }

    // Checked before the AI call, so it still works when the AI is down
    if (isEmergency(message)) {
      return res.json({
        success: true,
        data: {
          response:
            "⚠️ **THIS SOUNDS LIKE A MEDICAL EMERGENCY**\n\nPlease call emergency services immediately:\n- US/Canada: 911\n- UK: 999\n- EU: 112\n- UAE: 998\n\nOr go to the nearest emergency room right away. Do not wait for online advice. Your safety is the top priority.\n\nIf you are thinking about harming yourself, please tell someone near you now. In the US and Canada you can also call or text 988.",
          isEmergency: true,
        },
      });
    }

    if (message.length > MAX_MESSAGE_LENGTH) {
      return res.status(400).json({
        success: false,
        message: `Please keep your message under ${MAX_MESSAGE_LENGTH} characters.`,
      });
    }

    // Fetch user's health metrics for personalized context
    const userGoals = req.user?.patientInfo?.goals || {};
    const [metricsContext, recordsContext] = await Promise.all([
      buildMetricsContext(req.user._id, userGoals),
      req.user.role === "patient" ? buildRecordsContext(req.user, timeZone) : null,
    ]);

    try {
      if (!genAI) throw new Error("GEMINI_API_KEY is not set");

      // Build conversation context
      let prompt = SYSTEM_PROMPT + "\n\n";

      // Inject user's health metrics if available
      if (metricsContext) {
        prompt += metricsContext + "\n\n";
      }

      if (recordsContext) {
        prompt += recordsContext + "\n\n";
      }

      if (Array.isArray(conversationHistory) && conversationHistory.length > 0) {
        prompt += "Previous conversation:\n";
        conversationHistory.slice(-5).forEach((msg) => {
          prompt += `${msg?.role === "user" ? "User" : "Assistant"}: ${String(msg?.content ?? "").slice(0, MAX_HISTORY_LENGTH)}\n`;
        });
        prompt += "\n";
      }

      prompt += `User: ${message}\nAssistant:`;

      // Generate response
      const text = await generateText(genAI, prompt, { maxOutputTokens: MAX_OUTPUT_TOKENS });
      if (!text.trim()) throw new Error("Empty reply from Gemini");

      return res.json({
        success: true,
        data: {
          response: text,
          isEmergency: false,
        },
      });
    } catch (apiError) {
      console.error("Gemini API error:", apiError.message);

      const scripted = getScriptedReply(message, metricsContext);
      if (scripted) {
        return res.json({
          success: true,
          data: { response: scripted, isEmergency: false, mockMode: true },
        });
      }

      return res.status(503).json({
        success: false,
        message:
          "The health assistant is unavailable right now, so I can't answer that. If it's urgent, contact a doctor or your local emergency number.",
      });
    }
  } catch (error) {
    console.error("Chatbot error:", error);

    res.status(500).json({
      success: false,
      message: "Failed to process your message. Please try again.",
    });
  }
};

/**
 * Get suggested questions
 */
const getSuggestedQuestions = async (req, res) => {
  try {
    const questions = [
      "What are healthy blood pressure ranges?",
      "How much sleep should I get each night?",
      "What's a healthy resting heart rate?",
      "How can I improve my daily step count?",
      "What are signs I should see a doctor?",
      "How do I maintain healthy blood sugar levels?",
      "What's the importance of regular exercise?",
      "How much water should I drink daily?",
    ];

    res.json({
      success: true,
      data: questions,
    });
  } catch (error) {
    console.error("Get suggested questions error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to retrieve suggested questions",
    });
  }
};

module.exports = {
  sendChatMessage,
  getSuggestedQuestions,
};
