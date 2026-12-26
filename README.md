# DaanSetu

DaanSetu helps an NGO keep its donors. Every donor tool stops at "Thank you". This one also says "Your donation has been used", and checks whether that brings the donor back.

1. A donor gives on WhatsApp, on the web page, or in cash. Every donation lands on one record per donor, also from Razorpay, bank and offline files.
2. Once a month, Accounts brings in the expense sheet the centres already send. The software works out which donations paid for it: in each fund the oldest donation is used first.
3. Fundraising reads one page and approves it once. Donors whose donation is now used up are told, and every donation has a page of its own.
4. One in five of these donors, picked by chance, hears it about three months later. So the software can measure whether the message brings people back.
5. News for the quarterly report comes from the NGO's own website. Nobody types an event a second time.
6. The utilisation report, a proposal with real costs, and a company's statement of expenditure are Word files made from the same records.
7. A donor model suggests one next step per donor: thank, report, ask, offer monthly giving, or leave alone.

It is one Node.js program with one database file. It works without any keys; each key you add switches on one more service.

- Decisions, evidence, numbers and the demo script: [docs/DECISIONS.md](docs/DECISIONS.md)
- Colours, letters and layout rules: [DESIGN.md](DESIGN.md)
- Guide for NGO staff: [docs/STAFF-GUIDE.md](docs/STAFF-GUIDE.md)

## Try it with made-up data

You need Node.js 22.13 or newer.

1. Copy `.env.example` to `.env` and set `ADMIN_PASSWORD`.
2. Run:

   ```
   npm install
   npm run seed
   npm run demo-data
   ```

   `seed` makes 30,000 donors in `demo.db` (about 20 seconds) and prints the staff sign-ins. The centres, causes and website news are UPAY's own; the people and the money are made up, and every page says so. Your real database is never touched.
3. Open http://localhost:3000/admin. Sign in as `admin`, or as `fund`, `accounts`, `sunita` or `imran` with the printed password. Each role sees its own menu.
4. Donate on http://localhost:3000, for example ₹500 for Women Empowerment. The demo uses a UPI ID that does not exist, so play the bank yourself: as `accounts`, open **Donations → Payment requests** and press **Mark paid**. The donate page then links to the page of this donation, which says "Waiting".
5. On **Imports**, bring in `samples/4-expense-sheet.xlsx` and choose this month. The page of the donation now says "Used", with the centre and the reason.
6. On **Money used**, open this month and approve it. The donors are told, and http://localhost:3000/funds shows the month to everyone.
7. The other three files in `samples/` show how bank, Razorpay and offline lists become one record per donor. Import them in the order of their numbers.

Seed again before each demo: the expense sheet counts only once, and all dates start from today.

For phones, `npm run demo-data:public` gives a public `https://….trycloudflare.com` address. It needs `bin/cloudflared.exe` ([download](https://github.com/cloudflare/cloudflared/releases/latest), free, no account).

For a live WhatsApp chat, start with WhatsApp on. In PowerShell: `$env:WHATSAPP='on'; npm run demo-data`. The numbers of made-up donors are never dialled.

## Use it with real data

`npm start` uses `daansetu.db`. An older database is upgraded at the first start, and the old file is kept as `daansetu.db.v2.bak`. `npm run demo` does the same with a public address.

### Which key switches on what

| Service | Keys in `.env` | Without them |
|---|---|---|
| Razorpay payment links | `RAZORPAY_*` | Donors pay a UPI QR straight into the NGO's account, confirmed by the bank's SMS or by Accounts |
| WhatsApp Cloud API | `WHATSAPP_*` | An ordinary WhatsApp number, linked with the QR on the Settings page |
| AI drafts and unclear messages | `ANTHROPIC_API_KEY` | Fixed templates and rules |
| PAN fields | `PAN_KEY` | Hidden |
| Email when WhatsApp fails | `BREVO_API_KEY`, `EMAIL_FROM` | A task for staff |
| Automatic bank SMS | `SMS_*`, `BANK_*` | Accounts confirms UPI payments by hand or imports the statement |

The expense sheets and the website need no key. The website addresses are on the Settings page. They are read once a day, only the public WordPress pages and posts, and never anything behind a sign-in.

### Razorpay

1. In the Razorpay dashboard, switch to test mode and create API keys. Put them in `.env`.
2. Add a webhook to `<PUBLIC_URL>/api/razorpay/webhook` with the events `payment_link.paid`, `payment.failed` and `refund.processed`. Use the value of `RAZORPAY_WEBHOOK_SECRET` as its secret.
3. Give ₹1 through the donate page. If the webhook is late or lost, the server asks Razorpay itself.

### WhatsApp Cloud API

1. In Meta's developer site, create an app with WhatsApp, billed in rupees (from 1 January 2027 [Meta no longer delivers](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing) for Indian businesses with accounts in another currency). Copy the token, phone number ID and app secret into `.env`, and choose any text as `WHATSAPP_VERIFY_TOKEN`.
2. Set the webhook to `<PUBLIC_URL>/api/whatsapp/webhook` with the same verify token, and subscribe to `messages`.
3. Submit these templates in language `en`. Outside the 24 hours after a donor's last message, WhatsApp allows only approved templates.

| Name | Type | Text |
|---|---|---|
| `donation_ack` | Utility | Namaste {{1}}, we received your donation of {{2}} for {{3}} on {{4}}. Acknowledgement number: {{5}}. Thank you from all of us at {{6}}. |
| `donation_used` | Utility (Meta may move it to Marketing) | Namaste {{1}}, the donation you made on {{2}} has been used. It supported {{3}}. See what your donation did: {{4}} Send STOP to end these messages. |
| `impact_report` | Marketing, document header | Namaste {{1}}, your donation supported {{2}}. Your report for {{3}} is attached. Send STOP to end these reports. |
| `gentle_ask` | Marketing | Namaste {{1}}, {{2}} Send STOP to end these messages. |
| `report_correction` | Utility | Namaste {{1}}, please note this change. {{2}} Reply here if you have a question. |
| `centre_reminder` | Utility | Namaste! We have no update from {{1}} for {{2}} days. Please type what happened, for example: aaj 42 bachche aaye, maths test hua |

In `donation_used`, {{2}} is for example "3 October for Child Education" and {{3}} "the Jagdish Nagar centre in December: notebooks and books". Reports and requests go out between 9 am and 9 pm, and "has been used" from 5 pm, because in a large trial it worked best in the evening. `SEND_ANY_TIME=1` switches this off for a demo.

A Meta test number can write only to phones registered with it. That is enough for a demo.

### AI (Claude)

```
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

- With the sign-in, also set `ANTHROPIC_PROFILE=default` in `.env`. On a server, use a key.
- The model is `claude-opus-5-6`. It needs an account with 30-day data retention; an account set to zero retention gets an error, and the templates take over.
- If the model declines a request, Anthropic's API may answer with another Claude model (`fallbacks: 'default'` in `src/ai.js`).
- Phone numbers, emails, PAN and child names are removed before anything is sent. The model never decides on payments, sending or deleting.

### Bank SMS phone (for UPI without a gateway)

Banks send credit SMS only to the account's registered SIM, so an Android phone with that SIM passes them on.

1. Install [SMS Gateway for Android](https://github.com/capcom6/android-sms-gateway/releases/latest) (`app-release.apk`) and allow SMS and notifications.
2. Turn on **Local Server** and set the app **Online**. Copy the address, user name and password into `.env` as `SMS_GATEWAY_URL=http://<ip>:8080`, `SMS_GATEWAY_USER` and `SMS_GATEWAY_PASS`.
3. Under **Settings → Webhooks → Signing Key**, use the same value as `SMS_WEBHOOK_KEY`. Turn on **Settings → Ping** (every 5 minutes).
4. In Android, set the app's battery use to **Unrestricted**. Keep the phone charged and online.
5. Set `BANK_ACCOUNT_LAST4` and `BANK_SMS_SENDERS`. The sender is in the header of a credit SMS, for example `CENTBK`.
6. Start the server with the phone on the same Wi-Fi. It registers the phone by itself, and the Settings page shows it as **Online**.

Every UPI request gets its own paise (₹501.**37**), because bank SMS rarely carry a note. That allows 99 open requests per rupee amount every 6 hours.

## Put it on a server (Docker)

1. Get a small Linux server and point a domain at it.
2. Copy this folder there with a filled `.env`: set `DOMAIN=donate.example.org` and `PUBLIC_URL=https://donate.example.org`.
3. Run `docker compose up -d --build`. Caddy adds HTTPS.
4. Open `https://<domain>/admin`, check **Settings → Connections**, and turn on two-step sign-in for everyone.
5. Only with the SMS phone: from a laptop on the phone's Wi-Fi, with the same `.env`, run `npm run register-phone` once.
6. Backups are made daily in `/data/backups` (the last 14 are kept). Copy them and the `media` folder off the server. Keep `PAN_KEY` somewhere else.

Each NGO gets its own copy with its own database file.

## Files

| Path | What it does |
|---|---|
| `src/server.js` | Starts everything: web app, payment checks, sending, reminders, backups |
| `src/app.js` | Web pages and staff API, with a permission check on every route |
| `src/db.js` | Tables, upgrades of older databases, backups, log |
| `src/payments.js`, `src/razorpay.js`, `src/alerts.js` | Payment requests, matching, receipts; Razorpay; bank SMS |
| `src/imports.js`, `src/sheet.js`, `src/zip.js` | Files from Razorpay, the bank, the offline form, other donation websites and the centres; reading CSV and Excel without a package |
| `src/ledger.js` | Which donation paid for which expense. The only file that decides this |
| `src/notice.js`, `src/pages.js` | "Your donation has been used": who is told, the text, the comparison; the page of one donation and `/funds` |
| `src/website.js` | Centres and news from the NGO's website |
| `src/documents.js`, `src/docx.js` | Utilisation report, statement of expenditure and proposal as Word files |
| `src/chat.js`, `src/whatsapp.js`, `src/text.js` | WhatsApp conversations; the two ways to connect; reading amounts, dates and Hinglish |
| `src/activities.js`, `src/reports.js`, `src/pdf.js` | Centre updates and photos; drafts, checks, approval; the PDF |
| `src/ai.js` | The only file that talks to an AI provider |
| `src/donors.js`, `src/outbox.js` | Joining records, consent, STOP; every message out goes through one place that checks the rules |
| `src/growth.js`, `src/model.js`, `src/insights.js` | Donor groups and next steps; the model; dashboard numbers |
| `src/auth.js`, `src/secure.js` | Staff sign-in, roles, two-step codes; encryption and signatures |
| `public/donate.html`, `public/admin.html`, `public/ui/` | Donor page; staff pages |
| `scripts/` | `seed`, `demo`, `simulate-sms`, `register-phone`, `backtest`, `letter-test`; `xlsx.js` writes the sample sheet |

## Tests

- `npm test` takes a few seconds and needs no keys.
- `npm run backtest` repeats the test of the donor model on public data. The script says where to download the file.
- `npm run letter-test` repeats our test of “it has been used” on 4.6 million public donations. It takes a minute; the first time it downloads 750 MB to `data/donorschoose/`, which takes one to two hours. The last result is in `data/letter-test.json`.

## Known limits

- **Not yet tried against the real services:** Razorpay, the WhatsApp Cloud API, Claude and Brevo were tested with stand-ins. Try each once with test keys before showing it.
- **"Oldest donation first" is a rule, not a trace.** All money lies in one account, so the app says what a donation *supported*. The NGO's treasurer must agree to the rule and to which budget head belongs to which cause (Settings).
- **The list starts on 1 April** of the financial year of the first sheet. Money carried over from before is not in it.
- **Expense sheets** were tested with our own files, built from the columns in UPAY's Financial Policy. A real sheet may need one more column name in `COLUMNS` in `src/ledger.js`.
- **Websites** must run on WordPress. Instagram and Facebook are not read, because that needs the NGO's own login.
- **Linked WhatsApp number:** unofficial, and WhatsApp may block the number. It sends slowly for that reason. Use the Cloud API for real donors.
- **No voice notes:** the chat asks for typed text. Replies are in English; Hindi and Hinglish are understood.
- **Monthly giving:** staff set up UPI AutoPay in Razorpay and note the result on the donor's page.
- **Tax forms:** the receipt is not the tax certificate, and nothing is filed automatically. Accounts downloads the year-end list with PANs and fills the yearly statement from it. Addresses are not stored.
- **UPI QR:** GPay and PhonePe refuse payment links to a personal UPI ID but accept its QR. If the SMS phone is off, confirmations wait; the admin gets an alert after 15 minutes.
- **One server process per database.** A second one on the same file is not supported.
