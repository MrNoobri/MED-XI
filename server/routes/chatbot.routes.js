const express = require("express");
const rateLimit = require("express-rate-limit");
const router = express.Router();
const chatbotController = require("../controllers/chatbot.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { isEmergency } = require("../utils/emergency.util");

// Overuse limits per signed-in user. Emergency messages are never blocked.
// ponytail: counted in memory, so a server restart resets them. Use a MongoDB store if that matters.
const chatLimiter = (windowMs, limit, message) =>
  rateLimit({
    windowMs,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.user._id.toString(),
    skip: (req) =>
      typeof req.body?.message === "string" && isEmergency(req.body.message),
    message: { success: false, message },
  });

const perMinute = chatLimiter(60 * 1000, 10, "You're sending messages too quickly. Please wait a minute. If it's urgent, contact a doctor or your local emergency number.");
const perDay = chatLimiter(24 * 60 * 60 * 1000, 50, "You've reached today's limit for the health assistant. If it's urgent, contact a doctor or your local emergency number.");

// All routes require authentication
router.use(authenticate);

// Send message to chatbot
router.post("/message", perMinute, perDay, chatbotController.sendChatMessage);

// Get suggested questions
router.get("/suggestions", chatbotController.getSuggestedQuestions);

module.exports = router;
