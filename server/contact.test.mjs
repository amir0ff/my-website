import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createContactServer,
  createRateLimiter,
  extractClientIp,
  loadConfig,
  validateContactPayload,
} from "./contact.mjs";

async function startTestServer(overrides = {}) {
  const sentEmails = [];
  const verifyCalls = [];
  const config = loadConfig({
    TURNSTILE_SECRET_KEY: "test-secret",
    SMTP_PASS: "test-pass",
    RATE_LIMIT_MAX: "5",
    RATE_LIMIT_WINDOW_MS: "60000",
    ...overrides.env,
  });

  const server = createContactServer({
    config,
    verifyTurnstile:
      overrides.verifyTurnstile ??
      (async (params) => {
        verifyCalls.push(params);
        return true;
      }),
    sendMail:
      overrides.sendMail ??
      (async (mail) => {
        sentEmails.push(mail);
      }),
    rateLimiter: overrides.rateLimiter,
    logger: { error() {} },
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    baseUrl,
    sentEmails,
    verifyCalls,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

describe("extractClientIp", () => {
  it("trusts CF-Connecting-IP when proxied through loopback Nginx", () => {
    const ip = extractClientIp(
      { "cf-connecting-ip": "203.0.113.42", "x-real-ip": "198.51.100.1" },
      "127.0.0.1",
    );
    assert.equal(ip, "203.0.113.42");
  });

  it("ignores spoofed proxy headers when peer is not loopback", () => {
    const ip = extractClientIp(
      { "cf-connecting-ip": "203.0.113.42" },
      "198.51.100.9",
    );
    assert.equal(ip, "198.51.100.9");
  });
});

describe("validateContactPayload", () => {
  it("sanitizes CR/LF from name and email", () => {
    const result = validateContactPayload({
      name: "Amir\r\nBcc: evil@example.com",
      email: "user@example.com",
      message: "Hello\nthere",
      turnstileToken: "tok_123",
    });
    assert.ok(result.data);
    assert.equal(result.data.name, "Amir Bcc: evil@example.com");
    assert.equal(result.data.message, "Hello\nthere");
  });

  it("rejects invalid emails and missing fields", () => {
    assert.ok(validateContactPayload({ name: "A", email: "bad", message: "hi", turnstileToken: "t" }).error);
    assert.ok(validateContactPayload({ name: "", email: "a@b.co", message: "hi", turnstileToken: "t" }).error);
    assert.ok(validateContactPayload({ name: "A", email: "a@b.co", message: "", turnstileToken: "t" }).error);
    assert.ok(validateContactPayload({ name: "A", email: "a@b.co", message: "hi", turnstileToken: "" }).error);
  });
});

describe("contact HTTP server", () => {
  it("serves GET /api/health", async () => {
    const app = await startTestServer();
    try {
      const res = await fetch(`${app.baseUrl}/api/health`);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true });
    } finally {
      await app.close();
    }
  });

  it("verifies Turnstile and sends email on valid POST /api/contact", async () => {
    const app = await startTestServer();
    try {
      const res = await fetch(`${app.baseUrl}/api/contact`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "203.0.113.10",
        },
        body: JSON.stringify({
          name: "Jane Doe",
          email: "jane@example.com",
          message: "Hello from the contact form!",
          turnstileToken: "valid-token",
        }),
      });

      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true });
      assert.equal(app.verifyCalls.length, 1);
      assert.equal(app.verifyCalls[0].token, "valid-token");
      assert.equal(app.verifyCalls[0].remoteIp, "203.0.113.10");
      assert.equal(app.sentEmails.length, 1);
      assert.equal(app.sentEmails[0].email, "jane@example.com");
    } finally {
      await app.close();
    }
  });

  it("rejects failed Turnstile verification without sending mail", async () => {
    const app = await startTestServer({
      verifyTurnstile: async () => false,
    });
    try {
      const res = await fetch(`${app.baseUrl}/api/contact`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Bot",
          email: "bot@example.com",
          message: "Spam",
          turnstileToken: "bad-token",
        }),
      });

      assert.equal(res.status, 400);
      assert.equal(app.sentEmails.length, 0);
    } finally {
      await app.close();
    }
  });

  it("enforces per-IP rate limiting", async () => {
    let now = 1_000_000;
    const rateLimiter = createRateLimiter({
      maxRequests: 2,
      windowMs: 60_000,
      now: () => now,
    });
    const app = await startTestServer({ rateLimiter });
    try {
      const sendReq = () =>
        fetch(`${app.baseUrl}/api/contact`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "CF-Connecting-IP": "198.51.100.77",
          },
          body: JSON.stringify({
            name: "Jane",
            email: "jane@example.com",
            message: "Hello",
            turnstileToken: "tok",
          }),
        });

      assert.equal((await sendReq()).status, 200);
      assert.equal((await sendReq()).status, 200);
      const third = await sendReq();
      assert.equal(third.status, 429);
      assert.ok(third.headers.get("retry-after"));

      now += 61_000;
      assert.equal((await sendReq()).status, 200);
    } finally {
      await app.close();
    }
  });

  it("returns 502 when SMTP delivery fails", async () => {
    const app = await startTestServer({
      sendMail: async () => {
        throw new Error("SMTP connection refused");
      },
    });
    try {
      const res = await fetch(`${app.baseUrl}/api/contact`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Jane",
          email: "jane@example.com",
          message: "Hello",
          turnstileToken: "tok",
        }),
      });
      assert.equal(res.status, 502);
    } finally {
      await app.close();
    }
  });
});
