# DaanSetu Pay

DaanSetu Pay takes donations with **₹0 running cost**. There is no payment gateway and no paid WhatsApp API, and the donor never has to sign up.

The donor scans a poster QR, pays by UPI **straight into the NGO's own bank account**, and the page turns to **"Payment received ✓"** with a printable receipt. The backend handles everything else.

## How it works

```
Poster QR ─▶ donate page (no login) ─▶ name + mobile, scan QR for ₹501.37 ─▶ money lands in the NGO's bank account
                                                                              │
                                         bank sends its credit SMS to the account's registered mobile
                                                                              │
             Android phone holding that SIM + free "SMS Gateway for Android" app (signed webhook)
                                                                              ▼
   backend: read SMS ─▶ match the unique amount (₹501.37) / UTR ─▶ mark paid ─▶ gap-free receipt no.
            ─▶ donor's page flips to ✓ + receipt   ─▶ receipt on the donor's WhatsApp
            ─▶ admin dashboard   ─▶ admin WhatsApp alert if the phone goes silent or an SMS can't be read
```

- **Works with any Indian bank.** RBI requires an SMS alert for every electronic credit. A generic parser reads the wording used by Central Bank, SBI, HDFC, ICICI, Axis, BoB, PNB, Kotak and Union Bank; see `test/alerts.test.js`. An SMS that looks like a payment but can't be read is shown under **"Unread bank SMS"**, so nothing is lost silently.
- **Why the odd amount?** Bank SMS rarely include the UPI note, so every donation gets its own paise ending (₹501.**37**). This allows 99 different donors per rupee amount every 6 hours. When those run out, the page suggests the next rupee.
- **Why a phone?** Banks send the SMS only to the account's registered SIM. A cloud server can't hold a SIM, so the phone is the bank "sensor" and the server is the brain.
- **Safety checks:**
  - the SMS webhook is HMAC-signed
  - SMS are trusted only from the bank's sender ID (e.g. `JD-CENTBK-S`) and only for the NGO account's last 4 digits
  - OTP SMS are dropped and never stored
  - a repeated SMS can't produce a second receipt
  - public pages are reached only through 128-bit links
  - the donate endpoint is rate-limited
  - the admin area needs a password
  - the database is backed up daily (14 kept)

## Demo on the laptop

1. Download `cloudflared-windows-amd64.exe` from https://github.com/cloudflare/cloudflared/releases/latest and save it as **`bin/cloudflared.exe`**. Do this once; it's free and needs no account.
2. Run `npm run demo`. This prints a public `https://….trycloudflare.com` URL that works on any phone. The URL changes on every run.
3. Admin: open `<URL>/admin` (any username, `ADMIN_PASSWORD`), then click **Print donation poster**.
4. Scan the poster with a phone. Choose an amount and pay the exact amount shown.
5. **With the SMS phone set up** (below), the page flips to ✓ within seconds of the bank's SMS.

   **Rehearsal without the phone:** run `npm run simulate-sms -- 1.68`, using the exact amount from the page. This sends a signed fake SMS marked "SIMULATED TEST SMS". Use it for rehearsal only.

## Set up the SMS phone (Android, with the SIM registered to the NGO bank account)

1. On the phone, install **SMS Gateway for Android** (free, open source): https://github.com/capcom6/android-sms-gateway/releases/latest. Install `app-release.apk` and allow SMS and notification permissions.
2. In the app, turn on **Local Server** and set the app **Online**.
3. Copy the shown address, username and password into `.env` as `SMS_GATEWAY_URL=http://<ip>:8080`, `SMS_GATEWAY_USER` and `SMS_GATEWAY_PASS`.
4. In the app, open **Settings → Webhooks → Signing Key**. Either set it to the `SMS_WEBHOOK_KEY` value from `.env`, or copy the app's key into `.env`.
5. In the app, turn on **Settings → Ping** (every 5 min). The dashboard and the admin's WhatsApp alert use it to tell whether the phone is online.
6. In Android, open **Settings → Apps → SMS Gateway → Battery → Unrestricted**. Keep the phone charged and online.
7. Keep the phone on the **same Wi-Fi** as the laptop and start the server. It registers the phone automatically, and the dashboard shows **SMS phone: online**.
8. In `.env`, set `BANK_ACCOUNT_LAST4` and `BANK_SMS_SENDERS`. To find the sender, look at the header of a credit SMS from your bank (e.g. `CENTBK`).

## Production on any Linux VPS (Docker)

1. Get a VPS, e.g. Oracle Cloud Always-Free in Mumbai (₹0) or any ₹400–500/month VPS in Mumbai. Install Docker.
2. Point a domain's DNS A record at the VPS.
3. Copy this folder and create `.env` from `.env.example`. Set `DOMAIN=donate.example.org` and `PUBLIC_URL=https://donate.example.org`.
4. Run `docker compose up -d --build`. Caddy gets free HTTPS automatically.
5. Open `https://<domain>/admin`. Scan the WhatsApp QR with the NGO's WhatsApp, then print the poster.
6. From a laptop on the **same Wi-Fi as the SMS phone**, with the same `.env`, run `npm run register-phone` once. The phone then posts straight to the VPS.
7. Backups are written to `/data/backups` in the `data` volume. Copy them off the server regularly (VPS snapshots or rclone).

## Day-to-day

Nothing needs to be done. Optionally, upload the bank statement CSV in the dashboard now and then as a cross-check; re-uploading the same file is safe.

## Files

| Path | What it does |
|---|---|
| `src/payments.js` | Donations, unique-amount slots, matching, gap-free receipts, statement import |
| `src/alerts.js` | Bank SMS parser (any bank), webhook signature, sender check, phone registration |
| `src/server.js` | Public donate API, receipt page, SMS webhook, admin API, phone watchdog, backups |
| `src/bot.js` | Optional WhatsApp bot (Baileys) and admin alerts |
| `public/donate.html` | Donor page (choose amount → pay → ✓ receipt) |
| `public/admin.html` | Dashboard |
| `scripts/` | `demo` (tunnel + server), `simulate-sms` (rehearsal), `register-phone` (VPS setup) |

Tests: `npm test`

## Known limits

- **Personal UPI IDs.** GPay and PhonePe refuse payment *links* to a personal UPI ID but accept its QR, so the donate page uses a QR (on a phone: save it, then scan from gallery). A **merchant UPI ID on the NGO's current account** may allow one-tap links again, and 80G receipts need the money in the NGO's account anyway.
- **The phone is a single point of failure.** If it's off, confirmations wait until it's back; the watchdog alerts the admin after 15 minutes.
- **SMS delivery.** SMS are usually instant but can take minutes.
- **WhatsApp ban risk.** Baileys is unofficial and the number could be banned. That only affects the WhatsApp path; the web page keeps working.
- **Receipt format.** Have the NGO's CA confirm the 80G receipt wording.
