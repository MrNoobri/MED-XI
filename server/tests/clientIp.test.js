const http = require("http");
const express = require("express");
const rateLimit = require("express-rate-limit");
const { useClientIp } = require("../middleware/clientIp.middleware");

// Sends one request per set of headers to a route that allows one per visitor
const statuses = async (onRender, requests) => {
  const app = express();
  useClientIp(app, onRender);
  app.get("/", rateLimit({ windowMs: 60000, max: 1, validate: false }), (req, res) => res.send(req.ip));
  const server = http.createServer(app).listen(0);
  const out = [];
  for (const headers of requests) {
    out.push((await fetch(`http://127.0.0.1:${server.address().port}/`, { headers })).status);
  }
  server.close();
  return out;
};

const A = { "cf-connecting-ip": "203.0.113.1" };
const B = { "cf-connecting-ip": "203.0.113.2" };

test("on Render each visitor has their own limit", async () => {
  expect(await statuses(true, [A, B, A])).toEqual([200, 200, 429]);
});

test("a made-up X-Forwarded-For doesn't reset the limit", async () => {
  expect(await statuses(true, [A, { ...A, "x-forwarded-for": "198.51.100.9" }])).toEqual([200, 429]);
});

test("off Render the header is ignored", async () => {
  expect(await statuses(false, [A, B])).toEqual([200, 429]);
});
