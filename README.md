# Sahayogi

Sahayogi runs an NGO's donor work by itself. One real event at a centre becomes a donor update, a public post and a company proposal, without anyone logging in. And it shows which messages brought donations.

**The autopilot.** What it writes goes to the team's WhatsApp as a preview. A day after a phone received it, it goes out, unless somebody replies STOP. Only what a person must decide becomes a question, on one page or on WhatsApp. One switch in the settings turns the autopilot off.

1. **Who paid, and receipts.** Razorpay payments come with phone and e-mail and are booked at once; every night the app also asks Razorpay for the full list, so nothing is lost and no file is exported. It also reads the bank statement, bank SMS, payment screenshots and one sentence about cash. It asks "Who is it?" once for each payer and remembers the UPI ID.
2. **Reports by themselves.** It reads the NGO's website and its photos, its own Instagram posts, the centres' WhatsApp groups, a photo of the monthly paper report and the expense sheet. After each quarter it writes one report for each centre and one for all of them, also as Word and PowerPoint.
3. **New funds.** It reads what companies say on their own CSR pages, if their rules for robots allow it, and writes a proposal that answers their words with the NGO's centres and latest events. It lists companies to ask, each with a reason: donors who work there, past partners, CSR news, the government's CSR list. Every night it also looks for open calls for proposals, says who can apply and when they close, reminds staff before the last day and again before the next year's call. The proposal has the real cost per child. A person sends it, and the app asks a week later what they said.
4. **Dues.** Member fees, monthly donations and promises: two WhatsApp messages with a payment link, then a call card for staff.
5. **Answers.** "December me kitna aaya?" gives a number and a table. On Monday the founder gets five lines.
6. **What to do next.** It counts which groups of donors give again, or give for a cause, clearly more often than others, shows the numbers and invites them. Donors may add their birthday: it brings a yearly greeting and an answer by age group.

7. **Does asking work?** One in ten suitable donors, picked by chance, is not asked. After 30 days the app compares both groups. A request that brings next to nothing is stopped. With few donors it says "not known yet".
8. **New donors.** At most three Instagram posts a week from real news and the NGO's own photos, around giving days such as Daan Utsav and Diwali. It learns which themes reach people, asks new donors how they found the NGO, and says where a donation camp or a paid advert makes sense. It never spends money.
9. **Money back for volunteers.** They send the photo of a bill on WhatsApp. The app reads amount and day, somebody else approves, accounts pays and types the reference, and the expense joins the reports. The app never moves money.

It is one Node.js program with one database file. It works without any keys; each key you add switches on one more service.

- Guide for staff: [docs/STAFF-GUIDE.md](docs/STAFF-GUIDE.md)
- Test with a real user, 20 minutes: [docs/UPAY-TEST.md](docs/UPAY-TEST.md)
- Decisions, evidence, numbers and the demo script: [docs/DECISIONS.md](docs/DECISIONS.md)
- Colours, letters and layout rules: [DESIGN.md](DESIGN.md)

## Try it with made-up data

You need Node.js 22.13 or newer.

1. Copy `.env.example` to `.env` and set `ADMIN_PASSWORD`.
2. Run:

   ```
   npm install
   npm run seed
   npm run demo-data
   ```

   `seed` makes 30,000 donors in `demo.db` (about 40 seconds) and prints the staff sign-ins. The centres, causes and website news are UPAY's own; the people and the money are made up, and every page says so. Your real database is never touched.
3. Open http://localhost:3000/admin. Sign in as `accounts`, `fund`, `sunita` or `imran` with the printed password, or as `admin`. Each role gets its own questions.
4. As `accounts`, answer "Who is it?" and type *cash 500 Ramesh 98200 00000 education* in the box.
5. As `fund`, look at **Going out next**, stop one item, send another now, and make the proposal for ICICI Academy for Skills.
6. The files in `samples/` can be dropped on the page Today: an offline form, a bank statement, a Razorpay list and an expense sheet. Take them in the order of their numbers.

Seed again before each demo, because all dates start from today.

For phones, `npm run demo-data:public` gives a public `https://….trycloudflare.com` address. It needs `bin/cloudflared.exe` ([download](https://github.com/cloudflare/cloudflared/releases/latest), free, no account).

For a live WhatsApp chat, start with WhatsApp on. In PowerShell: `$env:WHATSAPP='on'; npm run demo-data`. The numbers of made-up donors are never dialled.

## Use it with real data

`npm start` uses `daansetu.db`. An older database is upgraded at the first start, and the old file is kept beside it, for example as `daansetu.db.v3.bak`. `npm run demo` does the same with a public address.

### Which key switches on what

| Service | Keys in `.env` | Without them |
|---|---|---|
| Razorpay payment links | `RAZORPAY_*` | Donors pay a UPI QR straight into the NGO's account, confirmed by the bank's SMS or by Accounts |
| WhatsApp Cloud API | `WHATSAPP_*` | An ordinary WhatsApp number, linked with the QR on the Settings page |
| AI for reports, posts, CSR pages, photos, unclear messages | `AI_KEY` | Fixed templates and rules; paper reports are typed; each photo from the website is a question |
| Instagram, the NGO's own account | `IG_TOKEN`, see [docs/INSTAGRAM.md](docs/INSTAGRAM.md) | Nothing is read or posted there; a demo only plays it |
| PAN fields | `PAN_KEY` | Hidden |
| Email when WhatsApp fails | `BREVO_API_KEY`, `EMAIL_FROM` | A task for staff |
| Automatic bank SMS | `SMS_*`, `BANK_*` | Accounts confirms UPI payments by hand or imports the statement |

Everything else needs no key. The website addresses are on the Settings page. They are read once a day, only the public WordPress pages and posts, and never anything behind a sign-in. WhatsApp groups are read only when the admin has switched them on, and only through a linked number: the Cloud API has no groups.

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
| `reminder` | Utility (Meta may move it to Marketing) | Namaste {{1}}, {{2}} |
| `going_out` | Utility | Good morning {{1}}. Tomorrow at this time I send: {{2}}. Reply STOP to stop all of it, or STOP and the number to stop one. |
| `team_report` | Utility, document header | Namaste {{1}}, the report for {{2}} is on its way to the donors. This copy is for you. |
| `bill_news` | Utility | Namaste {{1}}, your bill of {{2}} {{3}} Type my bills to see them all. |
| `questions` | Utility | Good morning {{1}}, {{2}} questions about donations wait for your answer. Reply to this message to see the first one. |
| `week` | Utility | Good morning {{1}}. Last week: {{2}} |

In `donation_used`, {{2}} is for example "3 October for Child Education" and {{3}} "the Jagdish Nagar centre in December: notebooks and books". Reports and requests go out between 9 am and 9 pm, and "has been used" from 5 pm, because in a large trial it worked best in the evening. `SEND_ANY_TIME=1` switches this off for a demo.

A Meta test number can write only to phones registered with it. That is enough for a demo.

### AI (Groq)

1. Make a key at https://console.groq.com/keys and put it in `.env` as `AI_KEY`.
2. In the same console, switch on **Zero Data Retention**. Without it, Groq may keep requests [for up to 30 days](https://console.groq.com/docs/your-data) to find abuse. Its [contract](https://console.groq.com/docs/legal/services-agreement) forbids training on them.
3. For a trial the free key is enough: [100 requests a day](https://console.groq.com/docs/rate-limits) for each model. The app counts them, keeps some for chats, and uses fixed texts when they are used up.
4. For real work use the paid plan, because on busy days 46 centres and 10,000 donors need more than that. Set a [monthly limit](https://console.groq.com/docs/spend-limits) of $5 under Settings, Billing, Limits, and `AI_PER_DAY=1000` in `.env`. At the limit the service stops answering and the app goes on with fixed texts, so the bill cannot grow. We expect about ₹4,400 a year, and never more than about ₹6,600; the calculation is in [docs/DECISIONS.md](docs/DECISIONS.md).

- Names, phone numbers, emails, PAN and UPI IDs are removed before anything is sent. Payment screenshots are read on your own computer.
- The photo of a paper report is the one exception: it goes to Groq as it is. That stays off until the admin allows it on the Settings page. Ask the centres to cover names first.
- Photos from the NGO's own website and Instagram, which are public already, are also shown to it, to ask whether somebody can be recognised. Photos from WhatsApp groups never are.
- AI cannot pay, send or delete. Code checks every number and name it writes. A text that fails the check stays a question for staff.
- Another provider with the same kind of interface: set `AI_URL`, `AI_MODEL` and `AI_PHOTO_MODEL`.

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
| `src/server.js` | Starts everything: web app, payment checks, sending, reading, reminders, backups |
| `src/app.js` | Web pages and staff API, with a permission check on every route |
| `src/cards.js` | The one list of questions, each with its answers and what they do. The page and WhatsApp both use it |
| `src/box.js`, `src/ask.js` | The box on the page Today: files, photos, cash, questions; the answers about numbers |
| `src/staff.js` | The same for staff on WhatsApp, the message at nine and the Monday summary |
| `src/imports.js`, `src/sheet.js`, `src/zip.js`, `src/screenshot.js` | Whose payment is it? Reading CSV, Excel and payment screenshots |
| `src/payments.js`, `src/razorpay.js`, `src/alerts.js` | Payment requests and receipts; Razorpay; bank SMS |
| `src/autopilot.js`, `src/proof.js` | Preview, a day of waiting, STOP, sending; who is not asked, and the comparison |
| `src/instagram.js`, `src/posts.js` | The NGO's own Instagram through Meta's API; posts, giving days, camps, adverts |
| `src/dues.js`, `src/leads.js`, `src/grants.js`, `src/csr.js` | Member fees, monthly donations and promises; companies to ask; calls for proposals; companies' own CSR pages |
| `src/ideas.js`, `src/birthdays.js` | Patterns in the NGO's own donations; birthday wishes |
| `src/website.js`, `src/groups.js`, `src/activities.js` | Facts from the website, the WhatsApp groups and the centres' own updates and photos |
| `src/reports.js`, `src/documents.js`, `src/docx.js`, `src/pptx.js`, `src/pdf.js` | Report texts, checks, approval, sending; the Word, PowerPoint and PDF files |
| `src/claims.js` | Bills that staff and volunteers paid: photo, approval, payment, expense |
| `src/ledger.js`, `src/notice.js`, `src/pages.js` | Which donation paid for which expense; the message "has been used"; the page of one donation and `/funds` |
| `src/chat.js`, `src/whatsapp.js`, `src/text.js` | Conversations with donors and centres; the two ways to connect; reading amounts, dates, names and Hinglish |
| `src/ai.js` | The only file that talks to an AI provider |
| `src/people.js`, `src/donors.js`, `src/outbox.js` | One person's page, copy and deletion of their data; joining records, consent, STOP; every message goes out through one place |
| `src/growth.js`, `src/model.js` | Donor groups and next steps; the donor model |
| `src/auth.js`, `src/secure.js`, `src/db.js` | Sign-in, roles, two-step codes; encryption; tables, upgrades, backups |
| `public/donate.html`, `public/admin.html`, `public/ui/` | Donor page; staff pages |
| `data/partners.json`, `data/companies.json`, `data/occasions.json` | UPAY's past partners from its annual report 2020-21; companies whose CSR page is read; giving days |
| `scripts/` | `seed`, `demo`, `test-month`, `simulate-sms`, `register-phone`, `backtest`, `letter-test` |

## Tests

- `npm test` takes a few seconds and needs no keys.
- `npm run test-month` plays three months of 300 made-up payments and counts how many needed a person (about 10 seconds). Nine of ten come by Razorpay; `npm run test-month -- mixed` plays an NGO with much cash and direct UPI.
- `npm run backtest` repeats the test of the donor model on public data. The script says where to download the file.
- `npm run letter-test` repeats our test of “it has been used” on 4.6 million public donations. It takes a minute; the first time it downloads 750 MB to `data/donorschoose/`, which takes one to two hours. The last result is in `data/letter-test.json`.

## Known limits

- **Not yet tried against the real services:** Razorpay, the WhatsApp Cloud API, Groq, Instagram and Brevo were tested with stand-ins. Try each once with test keys before showing it.
- **"Oldest donation first" is a rule, not a trace.** All money lies in one account, so the app says what a donation *supported*. The NGO's treasurer must agree to the rule and to which budget head belongs to which cause (Settings).
- **The list starts on 1 April** of the financial year of the first sheet. Money carried over from before is not in it.
- **Expense sheets** were tested with our own files, built from the columns in UPAY's Financial Policy. A real sheet may need one more column name in `COLUMNS` in `src/ledger.js`.
- **Automatic sending has a price:** a mistake that passes the checks goes out if nobody reads the preview.
- **The comparison needs people.** Requests to fewer than 50 donors are not compared, and a clear answer needs hundreds. In the demo one result is built in and marked in `scripts/last-days.js`.
- **Companies' pages:** many large firms refuse programs (Infosys, TCS, NTPC, Cummins and Persistent did on 26 Dec 2026). The app then leaves them alone. A sentence chosen without AI can miss the point, so read the proposal.
- **Websites** must run on WordPress. Facebook is not read, and other NGOs' Instagram numbers are not compared: both need a further login at Meta.
- **Linked WhatsApp number:** unofficial, and WhatsApp may block the number. It sends slowly for that reason. Use the Cloud API for real donors.
- **WhatsApp groups:** group messages arrive only while the linked number is connected. Older ones come in with WhatsApp's own export (group, **Export chat**, without media).
- **Handwriting** on a paper report is easy to misread, so a person confirms the sentence before it counts.
- **CSR news** gives few leads: one public feed that allows automatic reading. The government's list must be downloaded by hand.
- **Calls for proposals** come from two places: NGOBOX, which has no published rules about automatic reading, and the NGO portal of the Ministry of Tribal Affairs. Calls that open every year, such as SBI Foundation's, are listed in `data/calls.json`. If a page changes its layout, the app finds nothing there until `src/grants.js` is adapted.
- **Patterns** say what happened, not why, and need at least 100 people in a group. In the demo one pattern (Nagpur) is built in and labelled in `scripts/last-days.js`.
- **No voice notes:** the chat asks for typed text. Replies are in English; Hindi and Hinglish are understood.
- **Monthly giving:** a reminder with a payment link every month, not an automatic debit.
- **Tax forms:** the receipt is not the tax certificate, and nothing is filed automatically. Accounts downloads the year-end list with PANs and fills the yearly statement from it. The donor adds PAN and address on the page of the donation.
- **UPI QR:** GPay and PhonePe refuse payment links to a personal UPI ID but accept its QR. If the SMS phone is off, confirmations wait; the admin gets an alert after 15 minutes.
- **One server process per database.** A second one on the same file is not supported.
