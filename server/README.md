# Contact API Server (`amiroff.org`)

Replaces EmailJS + Google reCAPTCHA with Cloudflare Turnstile verification and direct SMTP delivery through Mailcow (`mail.amiroff.org:465`).

## Local Development

1. Copy `.env.example` to `.env` and fill in `VITE_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, and `SMTP_PASS` (or use Cloudflare's dummy test keys locally: site key `1x00000000000000000000AA` and secret key `1x0000000000000000000000000000000AA`).
2. Start the backend in one terminal:
   ```bash
   pnpm contact:dev
   ```
3. Start Vite in another terminal (proxies `/api/*` to `http://127.0.0.1:3010`):
   ```bash
   pnpm dev
   ```

## Production Setup on `amiroff.org`

1. Install the service directory and dependencies:
   ```bash
   sudo mkdir -p /opt/amiroff-contact /etc/amiroff-contact
   sudo cp -r server package.json pnpm-lock.yaml /opt/amiroff-contact/
   sudo pnpm --dir /opt/amiroff-contact install --prod --frozen-lockfile
   ```
2. Create `/etc/amiroff-contact/contact.env` with `0600` permissions (owned by `amiroff:amiroff`):
   ```env
   TURNSTILE_SECRET_KEY=<your-turnstile-secret-key>
   SMTP_HOST=mail.amiroff.org
   SMTP_PORT=465
   SMTP_SECURE=true
   SMTP_USER=inbox@amiroff.org
   SMTP_PASS=<your-smtp-password>
   CONTACT_FROM="Portfolio Contact <inbox@amiroff.org>"
   CONTACT_TO=inbox@amiroff.org
   ```
   ```bash
   sudo chown root:amiroff /etc/amiroff-contact
   sudo chmod 0750 /etc/amiroff-contact
   sudo chown amiroff:amiroff /etc/amiroff-contact/contact.env
   sudo chmod 0600 /etc/amiroff-contact/contact.env
   ```
3. Enable and start the `systemd` unit:
   ```bash
   sudo cp server/amiroff-contact.service /etc/systemd/system/amiroff-contact.service
   sudo systemctl daemon-reload
   sudo systemctl enable --now amiroff-contact.service
   curl -fsS http://127.0.0.1:3010/api/health
   ```
4. Add the block from `server/nginx-contact.conf.snippet` inside the `server_name amiroff.org;` block in `/etc/nginx/sites-enabled/amiroff.org.conf` (or via SystemOps `/hosting` raw vhost editor), then test and reload Nginx:
   ```bash
   sudo nginx -t && sudo systemctl reload nginx
   ```
