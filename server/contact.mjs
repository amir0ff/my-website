import http from "node:http";
import net from "node:net";
import nodemailer from "nodemailer";

const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const MAX_BODY_BYTES = 16 * 1024;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Strip CR/LF control characters to prevent email header injection.
 */
function sanitizeSingleLine(value) {
  return String(value ?? "")
    .replace(/[\r\n]+/g, " ")
    .trim();
}

function isLoopbackAddress(address) {
  if (!address) return false;
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function normalizeIp(raw) {
  if (typeof raw !== "string") return "";
  const candidate = raw.trim().replace(/^::ffff:/, "");
  return net.isIP(candidate) ? candidate : "";
}

/**
 * Extract the visitor IP, trusting proxy headers only when connected via local Nginx.
 */
export function extractClientIp(headers, remoteAddress = "") {
  const peerIp = normalizeIp(remoteAddress);
  if (isLoopbackAddress(remoteAddress) || isLoopbackAddress(peerIp)) {
    const cfIp = normalizeIp(headers["cf-connecting-ip"]);
    if (cfIp) return cfIp;

    const realIp = normalizeIp(headers["x-real-ip"]);
    if (realIp) return realIp;

    const forwardedFor = headers["x-forwarded-for"];
    if (typeof forwardedFor === "string") {
      const firstHop = normalizeIp(forwardedFor.split(",")[0]);
      if (firstHop) return firstHop;
    }
  }
  return peerIp || "unknown";
}

/**
 * Validate and normalize an incoming contact form submission.
 */
export function validateContactPayload(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: "Request body must be a JSON object." };
  }

  const name = sanitizeSingleLine(body.name);
  const email = sanitizeSingleLine(body.email);
  const message = typeof body.message === "string" ? body.message.trim() : "";
  const turnstileToken =
    typeof body.turnstileToken === "string" ? body.turnstileToken.trim() : "";

  if (!name || name.length > 120) {
    return { error: "Please enter a valid name (1–120 characters)." };
  }
  if (!email || email.length > 254 || !EMAIL_PATTERN.test(email)) {
    return { error: "Please enter a valid email address." };
  }
  if (!message || message.length > 5000) {
    return { error: "Please enter a message (1–5000 characters)." };
  }
  if (!turnstileToken || turnstileToken.length > 4096) {
    return { error: "Please complete the verification check." };
  }

  return { data: { name, email, message, turnstileToken } };
}

/**
 * In-memory sliding-window rate limiter keyed by client IP.
 */
export function createRateLimiter({
  maxRequests = 5,
  windowMs = 10 * 60 * 1000,
  now = () => Date.now(),
} = {}) {
  const hits = new Map();

  function prune(currentTime) {
    const cutoff = currentTime - windowMs;
    for (const [key, timestamps] of hits) {
      const recent = timestamps.filter((t) => t > cutoff);
      if (recent.length === 0) {
        hits.delete(key);
      } else {
        hits.set(key, recent);
      }
    }
  }

  return {
    check(key) {
      const currentTime = now();
      if (hits.size > 500) prune(currentTime);

      const cutoff = currentTime - windowMs;
      const recent = (hits.get(key) || []).filter((t) => t > cutoff);

      if (recent.length >= maxRequests) {
        const retryAfterSec = Math.max(1, Math.ceil((recent[0] + windowMs - currentTime) / 1000));
        hits.set(key, recent);
        return { allowed: false, retryAfterSec };
      }

      recent.push(currentTime);
      hits.set(key, recent);
      return { allowed: true, retryAfterSec: 0 };
    },
  };
}

/**
 * Verify a Cloudflare Turnstile response token against Cloudflare's siteverify API.
 */
export async function verifyTurnstileToken({
  secret,
  token,
  remoteIp,
  fetchImpl = globalThis.fetch,
}) {
  const form = new URLSearchParams({
    secret,
    response: token,
  });
  if (remoteIp && remoteIp !== "unknown") {
    form.set("remoteip", remoteIp);
  }

  const response = await fetchImpl(TURNSTILE_VERIFY_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
    signal: AbortSignal.timeout(8000),
  });

  if (!response.ok) {
    throw new Error(`Turnstile verification HTTP ${response.status}`);
  }

  const result = await response.json();
  return Boolean(result && result.success);
}

/**
 * Parse runtime configuration from environment variables.
 */
export function loadConfig(env = process.env) {
  const port = Number.parseInt(env.PORT || "3010", 10);
  const smtpPort = Number.parseInt(env.SMTP_PORT || "465", 10);
  const smtpSecure = env.SMTP_SECURE ? env.SMTP_SECURE === "true" : smtpPort === 465;

  return {
    host: env.HOST || "127.0.0.1",
    port: Number.isFinite(port) ? port : 3010,
    turnstileSecretKey: (env.TURNSTILE_SECRET_KEY || "").trim(),
    smtpHost: (env.SMTP_HOST || "mail.amiroff.org").trim(),
    smtpPort: Number.isFinite(smtpPort) ? smtpPort : 465,
    smtpSecure,
    smtpUser: (env.SMTP_USER || "inbox@amiroff.org").trim(),
    smtpPass: env.SMTP_PASS || "",
    contactFrom: (env.CONTACT_FROM || `Portfolio Contact <${env.SMTP_USER || "inbox@amiroff.org"}>`).trim(),
    contactTo: (env.CONTACT_TO || env.SMTP_USER || "inbox@amiroff.org").trim(),
    allowedOrigins: (env.ALLOWED_ORIGINS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    rateLimitMax: Number.parseInt(env.RATE_LIMIT_MAX || "5", 10) || 5,
    rateLimitWindowMs: Number.parseInt(env.RATE_LIMIT_WINDOW_MS || String(10 * 60 * 1000), 10) || 600000,
  };
}

/**
 * Create a nodemailer SMTP sender targeting the configured Mailcow server.
 */
export function createSmtpSender(config) {
  const transporter = nodemailer.createTransport({
    host: config.smtpHost,
    port: config.smtpPort,
    secure: config.smtpSecure,
    auth: {
      user: config.smtpUser,
      pass: config.smtpPass,
    },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });

  return async function sendMail({ name, email, message, clientIp }) {
    const body = [
      `Name: ${name}`,
      `Email: ${email}`,
      `IP: ${clientIp}`,
      "",
      message,
    ].join("\n");

    await transporter.sendMail({
      from: config.contactFrom,
      to: config.contactTo,
      replyTo: { name, address: email },
      subject: `[amiroff.org] Contact from ${name}`,
      text: body,
    });
  };
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;

    req.on("data", (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        const err = new Error("Payload too large");
        err.statusCode = 413;
        req.destroy();
        reject(err);
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(JSON.parse(raw));
      } catch {
        const err = new Error("Invalid JSON body.");
        err.statusCode = 400;
        reject(err);
      }
    });

    req.on("error", (err) => {
      reject(err);
    });
  });
}

function resolveCorsHeaders(origin, allowedOrigins) {
  if (!origin || allowedOrigins.length === 0) return {};
  if (allowedOrigins.includes(origin)) {
    return {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      Vary: "Origin",
    };
  }
  return null;
}

/**
 * Build the HTTP request listener for /api/health and /api/contact.
 */
export function createContactHandler({
  config,
  verifyTurnstile = (params) => verifyTurnstileToken(params),
  sendMail = createSmtpSender(config),
  rateLimiter = createRateLimiter({
    maxRequests: config.rateLimitMax,
    windowMs: config.rateLimitWindowMs,
  }),
  logger = console,
}) {
  return async function handleRequest(req, res) {
    const pathname = new URL(req.url || "/", "http://localhost").pathname;
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : "";
    const corsHeaders = resolveCorsHeaders(origin, config.allowedOrigins);

    if (req.method === "GET" && pathname === "/api/health") {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname !== "/api/contact") {
      sendJson(res, 404, { error: "Not found." });
      return;
    }

    if (corsHeaders === null) {
      sendJson(res, 403, { error: "Origin not allowed." });
      return;
    }

    if (req.method === "OPTIONS") {
      res.writeHead(204, corsHeaders);
      res.end();
      return;
    }

    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed." }, { Allow: "POST, OPTIONS", ...corsHeaders });
      return;
    }

    const contentType = String(req.headers["content-type"] || "").toLowerCase();
    if (!contentType.includes("application/json")) {
      sendJson(res, 415, { error: "Content-Type must be application/json." }, corsHeaders);
      return;
    }

    const clientIp = extractClientIp(req.headers, req.socket?.remoteAddress);
    const rateCheck = rateLimiter.check(clientIp);
    if (!rateCheck.allowed) {
      sendJson(
        res,
        429,
        { error: "Too many messages sent. Please wait a few minutes and try again." },
        { "Retry-After": String(rateCheck.retryAfterSec), ...corsHeaders },
      );
      return;
    }

    let rawBody;
    try {
      rawBody = await readJsonBody(req);
    } catch (err) {
      const status = err?.statusCode === 413 ? 413 : 400;
      sendJson(res, status, { error: err?.message || "Invalid request body." }, corsHeaders);
      return;
    }

    const validated = validateContactPayload(rawBody);
    if (validated.error) {
      sendJson(res, 400, { error: validated.error }, corsHeaders);
      return;
    }

    const { name, email, message, turnstileToken } = validated.data;

    try {
      const verified = await verifyTurnstile({
        secret: config.turnstileSecretKey,
        token: turnstileToken,
        remoteIp: clientIp,
      });
      if (!verified) {
        sendJson(
          res,
          400,
          { error: "Verification failed. Please complete the check and try again." },
          corsHeaders,
        );
        return;
      }
    } catch (err) {
      logger.error("Turnstile verification error:", err);
      sendJson(
        res,
        502,
        { error: "Unable to verify security check right now. Please try again." },
        corsHeaders,
      );
      return;
    }

    try {
      await sendMail({ name, email, message, clientIp });
      sendJson(res, 200, { ok: true }, corsHeaders);
    } catch (err) {
      logger.error("SMTP delivery error:", err);
      sendJson(
        res,
        502,
        { error: "Failed to deliver message. Please try again later." },
        corsHeaders,
      );
    }
  };
}

export function createContactServer(deps) {
  return http.createServer(createContactHandler(deps));
}
