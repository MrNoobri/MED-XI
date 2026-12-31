// On Render every request arrives through Render's proxy, so req.ip is the proxy
// and all visitors would share one login limit. Cloudflare, in front of Render,
// puts the visitor's address in CF-Connecting-IP and overwrites any value they send.
// X-Forwarded-For is not used, because Render keeps whatever the visitor put there.
// Off Render nothing changes, since there anyone could set the header themselves.
const useClientIp = (app, onRender = process.env.RENDER === "true") => {
  if (!onRender) return;
  app.set("trust proxy", 1); // the request does come through a proxy
  app.use((req, res, next) => {
    const ip = req.headers["cf-connecting-ip"];
    if (ip) Object.defineProperty(req, "ip", { value: ip });
    next();
  });
};

module.exports = { useClientIp };
