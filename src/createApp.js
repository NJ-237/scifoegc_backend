const cors = require("cors");
const express = require("express");
const { ipKeyGenerator, rateLimit } = require("express-rate-limit");
const { login, requireAdmin } = require("./auth");
const certificatesRouter = require("./certificates");
const eventsRouter = require("./events");
const languagesRouter = require("./languages");
const { picturesRouter } = require("./pictures");

/** Receives its dependencies so that tests can use a fake database and sign-in. */
function createApp({ db, auth, checkPassword, allowedOrigins = [], siteUrl = "https://scifoegc.org", trustProxy = 0, logger = console }) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", trustProxy);
  app.use(cors({ origin: allowedOrigins, maxAge: 3600 }));

  app.use("/api", (req, res, next) => {
    // Browsers revalidate each time, so admin edits show up immediately.
    res.set("Cache-Control", "no-cache");
    next();
  });

  app.get("/api/health", (req, res) => {
    res.json({ ok: true });
  });

  const loginLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    skipSuccessfulRequests: true,
    // Behind a proxy, visitors can share an address. Counting per account as
    // well keeps one person's mistakes from blocking everyone else.
    keyGenerator: (req) => `${ipKeyGenerator(req.ip)} ${String(req.body?.email).trim().toLowerCase()}`,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many attempts. Please try again later." },
  });
  app.post("/api/auth/login", express.json({ limit: "10kb" }), loginLimit, async (req, res) => {
    const session = await login({ auth, checkPassword }, req.body);
    res.set("Cache-Control", "no-store").json(session);
  });

  const adminOnly = requireAdmin(auth);
  app.use("/api", certificatesRouter({ db, adminOnly, siteUrl }));
  app.use("/api/events", eventsRouter({ db, adminOnly }));
  app.use("/api/languages", languagesRouter({ db, adminOnly }));
  app.use("/api/pictures", picturesRouter({ db, adminOnly }));
  app.use("/api/private-pictures", picturesRouter({ db, adminOnly, isPrivate: true }));

  app.use((req, res) => {
    res.status(404).json({ error: "Not found." });
  });

  // Express recognises error handlers by their four arguments.
  app.use((error, req, res, next) => {
    // gRPC code 3 = INVALID_ARGUMENT, e.g. nested arrays or oversized documents
    const status = error.code === 3 ? 400 : error.status || 500;
    if (status >= 500) logger.error("Request failed", error);
    res.status(status).json({
      error: status >= 500 ? "Something went wrong on the server." : error.message,
    });
  });

  return app;
}

module.exports = createApp;
