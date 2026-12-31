require("dotenv").config();
const dns = require("dns");
dns.setServers(["8.8.8.8", "8.8.4.4"]);
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const mongoose = require("mongoose");
const cors = require("cors");
const cookieParser = require("cookie-parser");
const path = require("path");
const fs = require("fs");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const mongoSanitize = require("express-mongo-sanitize");
const { verifyToken } = require("./utils/jwt.util");
const { getLinkedUserIds } = require("./utils/providerAccess");
const { useClientIp } = require("./middleware/clientIp.middleware");
const Message = require("./models/Message.model");

const app = express();
useClientIp(app);
const httpServer = http.createServer(app);
const clientDistPath = path.resolve(__dirname, "../client/dist");
const clientIndexPath = path.join(clientDistPath, "index.html");

const defaultClientOrigins = ["http://localhost:5173", "http://localhost:5174"];
const allowedClientOrigins = (process.env.CLIENT_URL || defaultClientOrigins.join(","))
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

const isLocalDevOrigin = (origin) => /^https?:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin);

const isOriginAllowed = (origin) =>
  allowedClientOrigins.includes(origin) ||
  (process.env.NODE_ENV !== "production" && isLocalDevOrigin(origin));

const corsOriginDelegate = (origin, callback) => {
  // Allow non-browser clients (Postman/curl) that do not send an Origin header.
  if (!origin) return callback(null, true);
  if (isOriginAllowed(origin)) return callback(null, true);
  return callback(new Error(`Not allowed by CORS: ${origin}`));
};

const getCookieValue = (cookieHeader, name) => {
  if (!cookieHeader) return null;

  for (const part of cookieHeader.split(";")) {
    const [rawKey, ...rest] = part.trim().split("=");
    if (rawKey === name) {
      return decodeURIComponent(rest.join("="));
    }
  }

  return null;
};

// Socket.io
const io = new Server(httpServer, {
  cors: { origin: corsOriginDelegate, credentials: true },
});

// Socket.io auth middleware
io.use((socket, next) => {
  const token =
    socket.handshake.auth?.token ||
    getCookieValue(socket.handshake.headers?.cookie, "accessToken");
  if (!token) return next(new Error("Authentication required"));
  const decoded = verifyToken(token);
  if (!decoded) return next(new Error("Invalid token"));
  socket.userId = decoded.userId;
  socket.userRole = decoded.role;
  next();
});

// Track online users: userId -> Set of socketIds
const onlineUsers = new Map();

// Tell only the people this user has appointments with, not every user
const announcePresence = async (event, userId, role) => {
  try {
    const ids = await getLinkedUserIds(userId, role);
    if (ids.length) io.to(ids.map((id) => `user:${id}`)).emit(event, userId);
  } catch (err) {
    console.error("Failed to announce presence:", err.message);
  }
};

io.on("connection", (socket) => {
  const userId = socket.userId;

  // Track online status
  if (!onlineUsers.has(userId)) onlineUsers.set(userId, new Set());
  onlineUsers.get(userId).add(socket.id);
  announcePresence("user-online", userId, socket.userRole);

  // Join personal room for direct messages
  socket.join(`user:${userId}`);

  socket.on("join-conversation", (conversationId) => {
    // Conversation ids are the two user ids joined by "_"
    if (typeof conversationId !== "string" || !conversationId.split("_").includes(userId)) return;
    socket.join(`conversation:${conversationId}`);
  });

  socket.on("leave-conversation", (conversationId) => {
    socket.leave(`conversation:${conversationId}`);
  });

  // Only pass typing events on inside the sender's own conversation
  for (const event of ["typing", "stop-typing"]) {
    socket.on(event, (data) => {
      const { conversationId, recipientId } = data || {};
      if (!recipientId || conversationId !== Message.createConversationId(userId, recipientId)) return;
      // Also send to recipient's personal room in case they haven't joined conversation
      socket
        .to([`conversation:${conversationId}`, `user:${recipientId}`])
        .emit(event, { userId, conversationId });
    });
  }

  socket.on("disconnect", () => {
    const sockets = onlineUsers.get(userId);
    if (sockets) {
      sockets.delete(socket.id);
      if (sockets.size === 0) {
        onlineUsers.delete(userId);
        announcePresence("user-offline", userId, socket.userRole);
      }
    }
  });
});

// Make io accessible to controllers
app.set("io", io);
app.set("onlineUsers", onlineUsers);

// Middleware
app.use(
  cors({
    origin: corsOriginDelegate,
    credentials: true,
  }),
);
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        connectSrc: [
          "'self'",
          "https://prod.spline.design",
          "https://*.spline.design",
          "https://unpkg.com",
          "wss:",
          "ws:",
        ],
        imgSrc: ["'self'", "data:", "blob:", "https:"],
        styleSrc: ["'self'", "'unsafe-inline'", "https:"],
        scriptSrc: [
          "'self'",
          "'unsafe-inline'",
          "'unsafe-eval'",
          "https:",
          "https://unpkg.com",
        ],
        fontSrc: ["'self'", "data:", "https:"],
        mediaSrc: ["'self'", "data:", "blob:", "https:"],
        workerSrc: ["'self'", "blob:", "https://unpkg.com"],
      },
    },
  }),
);
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));
// NoSQL injection prevention (Express 5 compatible — req.query is read-only).
// Must come after the body parsers: before them req.body is still empty.
app.use((req, res, next) => {
  if (req.body && typeof req.body === "object") mongoSanitize.sanitize(req.body);
  next();
});
app.use(cookieParser());

// Rate limiter
const isDevelopment = process.env.NODE_ENV !== "production";

const generalLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: isDevelopment ? 1000 : 300,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) =>
    isDevelopment &&
    (req.path === "/auth/me" || req.path === "/auth/refresh"),
  message: {
    success: false,
    message: "Too many requests, please try again later",
  },
});

app.use("/api", generalLimiter);

// Serve uploaded files
app.use("/uploads", express.static(path.join(__dirname, "uploads")));

// MongoDB Connection
mongoose
  .connect(process.env.MONGODB_URI)
  .then(() => console.log("✓ MongoDB connected successfully"))
  .catch((err) => {
    console.error("✗ MongoDB connection error:", err);
    process.exit(1);
  });

// Routes
app.get("/health", (req, res) => {
  res.json({
    status: "OK",
    message: "MEDXI API Server is running",
    timestamp: new Date().toISOString(),
  });
});

// API Routes
app.use("/api/auth", require("./routes/auth.routes"));
app.use("/api/health-metrics", require("./routes/healthMetrics.routes"));
app.use("/api/appointments", require("./routes/appointment.routes"));
app.use("/api/messages", require("./routes/message.routes"));
app.use("/api/alerts", require("./routes/alert.routes"));
app.use("/api/chatbot", require("./routes/chatbot.routes"));
app.use("/api/googlefit", require("./routes/googlefit.routes"));
app.use("/api/medications", require("./routes/medication.routes"));
app.use("/api/gamification", require("./routes/gamification.routes"));
app.use("/api/admin", require("./routes/admin.routes"));
app.use("/api/export", require("./routes/export.routes"));
app.use("/api/feedback", require("./routes/feedback.routes"));
app.use("/api/recipes", require("./routes/recipe.routes"));

if (fs.existsSync(clientIndexPath)) {
  app.use(express.static(clientDistPath));

  app.get(/^\/(?!api|uploads).*/, (req, res) => {
    res.sendFile(clientIndexPath);
  });
}

// Error handling middleware
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(err.status || 500).json({
    success: false,
    message: err.message || "Internal server error",
    ...(process.env.NODE_ENV === "development" && { stack: err.stack }),
  });
});

// 404 handler
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: "Route not found",
  });
});

const PORT = process.env.PORT || 5000;

httpServer.listen(PORT, () => {
  console.log(`✓ Server running on port ${PORT}`);
  console.log(`✓ Environment: ${process.env.NODE_ENV}`);
  console.log(`✓ Allowed client origins: ${allowedClientOrigins.join(", ")}`);
});

module.exports = { app, httpServer, io };
