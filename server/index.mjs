import { createContactServer, loadConfig } from "./contact.mjs";

const config = loadConfig(process.env);

const missing = [];
if (!config.turnstileSecretKey) missing.push("TURNSTILE_SECRET_KEY");
if (!config.smtpPass) missing.push("SMTP_PASS");

if (missing.length > 0) {
  console.error(`Missing required environment variable(s): ${missing.join(", ")}`);
  process.exit(1);
}

const server = createContactServer({ config });

server.listen(config.port, config.host, () => {
  console.log(`Contact API listening on http://${config.host}:${config.port}`);
});

function shutdown(signal) {
  console.log(`Received ${signal}, shutting down contact API...`);
  server.close(() => process.exit(0));
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
