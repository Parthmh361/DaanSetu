# Decisions for the UPAY donor platform

26 December 2026, for Track 2 of Samadhan 26-27. Everything marked *assumed* changes when UPAY answers. The slides and the document for the 8 deliverables are in the folder `submission`, next to this one.

## 1. The main decisions

| Open point | Decision | Why |
|---|---|---|
| What makes us different? | **One real event at a centre becomes a donor update, a public post and a company proposal, without anyone logging in. And the app proves which messages brought donations.** | Razorpay already tells UPAY who paid, so "we remember the payer" is no advantage. Work that does itself, and an honest answer to "did it help?", are. We found no donor tool that leaves out a random tenth and reports the difference; we cannot promise that no other team has it. |
| Who approves messages to donors? | **Nobody has to.** The team gets a preview on WhatsApp; a day after a phone received it, it goes out unless somebody replies STOP. | The user's decision of 26 Dec 2026. It replaces the older rule "staff approve every AI text". Texts with a number that is not in the records or a possible child's name are held back and become a question. |
| How do staff use it? | **One question at a time,** with two or three buttons, on the page Today or on WhatsApp. Three pages in all: Today, People, Reports. **Today** opens with the money of the day and the last 14 days, then the question; beside it what worked, as bars. | Our first version had ten pages. It worked, but nobody would have used it. |
| Where do the facts in reports come from? | **Five sources, read by the app:** UPAY's website with its photos, its own Instagram through Meta's API, the centres' WhatsApp groups, a photo of the monthly paper report, the expense sheets. | UPAY writes these already ([Program Policy](https://upayngo.org/wp-content/uploads/2026/09/Program-Policy_12th-June-26_Signed.pdf), p. 25 and 27). The website alone is not enough: its last post is from 30 September 2026. |
| How are new funds found? | **A list of companies, each with a reason and a next date.** Donors who work there, past partners, CSR news, the government's CSR list. | A name without a reason is not a lead. The app reads the company's own CSR page and answers its words. It never writes to a company; a person presses Send, because the first mail to a stranger carries UPAY's name. |
| Which AI? | **Groq, paid plan with a limit of $5 a month.** The free key is for trials. Rules and fixed texts do the work without it. | Low cost with a fixed upper end, and its contract forbids training on our data. |
| Voice notes | **No.** | Less cost, fewer mistakes. |
| Tech stack | Node.js, one program, one SQLite file | One thing to run and one file to back up. Fast with 30,000 donors (section 6). |
| What does "standalone" mean? | **We never touch UPAY's live systems. We read their files and messages.** | No access to ask for, and no "another isolated database". |
| Deadline | **5 January 2027** (*assumed*). No new features after 2 January. | The time goes into real keys, real files and rehearsal. |

## 2. What each of us does next

| Who | Until | Task |
|---|---|---|
| D | 27 Dec | Send UPAY the questions in section 4, and the notice about the public dataset (section 8). |
| A | 27 Dec | Link the spare WhatsApp number (Settings, Connections). Add it to one centre group and tell the members why. Razorpay test keys and webhook. |
| B | 27 Dec | Groq key in `.env` as `AI_KEY`, with Zero Data Retention on. Compare one quarterly report written with AI with the version without. |
| C | 28 Dec | Real files from UPAY: one bank statement, one expense sheet, one group export, one paper report with names covered. If a column is not recognised, add its name (`FIELDS` in `src/imports.js`, `COLUMNS` in `src/ledger.js`). |
| D | 28 Dec | Download the government's CSR list from csr.gov.in and drop it on the page Today. |
| C | 3 Jan | The 20-minute test with somebody from UPAY: [UPAY-TEST.md](UPAY-TEST.md). Time and mistakes go on slide 4. |
| All | 4 Jan | Team name and members on slide 1. Rehearse twice, record the backup video. |

## 3. Choices made while building

**Who paid?** (`src/imports.js`)
- The order: payment ID, the donor's screenshot, an open payment request, phone or email, a remembered UPI ID. A name alone is never enough; it becomes a question with up to three likely people.
- One answer settles all payments from the same UPI ID, also later ones. **Undo** takes all of them back.
- A volunteer who banks collected cash is remembered as a collector and never becomes the donor.
- A screenshot only says who paid. The receipt waits for the bank. Two people who claim one payment become a question.
- A named UPI payment is its payer's own donation, even when cash of the same amount is waiting. (Our test months showed that asking here was only noise.)

**Reports by themselves** (`src/reports.js`)
- Only sentences that state a fact are kept. Names, phone numbers, health and money details are dropped. The rest of a group chat is not stored.
- Numbers, names, dates and money are filled in by code. AI only joins the facts into sentences, and code compares every number with the records.
- A child's known name, a number that is not in the records, or a claim such as "all the children" blocks a report.
- One preview covers all centres together. Nobody gets two reports for one quarter.
- The quarterly report goes out by itself and follows the cause the donor gave for: every kind of activity counted by code, and up to six sentences from our own website or Instagram word for word. Who gave "wherever it is needed most", or for a cause without news, gets the whole story.
- Handwriting is easy to misread, so a person confirms what was read from a paper report.

- A donor who types "report" gets their own PDF at once, also without having agreed to news, because they asked for it. It counts only donations made before the end of that quarter.
- Everybody who may approve gets the approved report as a PDF on WhatsApp, once, between 9 and 18 o'clock. It names no donor.

**New funds** (`src/leads.js`)
- One new company at a time, at most two answers a day. Every "yes" gets a date, and the app asks again on that day.
- The proposal uses what one child's month really cost in the last three months.
- **Suggestions** (`src/suggest.js`) put the calendar, open calls, companies and donor patterns in one panel on Today, and the first of each on WhatsApp on Mondays. They send nothing: each leads to a question or a page. If the Monday message fails it is not repeated, so nobody gets the other messages twice.
- We read only sites whose rules allow it. The CSR Journal does; India CSR forbids copying; csr.gov.in blocks automatic reading, so its list is dropped in by hand once a year.

**Companies' own CSR pages** (`src/csr.js`)
- Larger companies must [publish their CSR policy and projects](https://ca2013.com/rule/rule-9-companies-corporate-social-responsibility-policy-rules-2014/) on their website, if they have one. The app reads robots.txt first, follows each redirect by hand, and reads at most three pages of a site every 90 days.
- A site that refuses, or that checks whether visitors are people, is left alone. On 26 Dec 2026 ICICI Foundation, Tata Chemicals, Zensar and JSW could be read and name a cause of ours. Infosys, TCS, NTPC, NSPCL, Cummins and Persistent refuse. Being an NGO changes nothing about this.
- Only causes and places that stand on the page count. AI can only shorten that list and choose the sentence; it cannot add. Only office addresses are kept, never one person's.

**Autopilot** (`src/autopilot.js`)
- The day of waiting starts when WhatsApp says that a phone *received* the preview. Changed words start it again. Previews come between 9 and 18 o'clock, not on Sundays.
- If the program stops while sending, a person is asked. Nothing is ever sent twice.
- Complete centre updates are saved without a preview, because nothing leaves the house. A missed donation under ₹1,000 is let go after two reminders; from there on a person is asked to call.

**Does asking work?** (`src/proof.js`)
- From 50 people on, one in ten is not asked. Both groups are compared after 30 days, all rounds of a year together, by who gave at all.
- "Works" needs 100 people in each group and three standard errors, because the app looks every night. A test with no real effect must stay quiet.

**Instagram** (`src/instagram.js`, `src/posts.js`)
- Only the account's own login and Meta's API. Scraping is forbidden there. Comparing with other NGOs needs a second login at Meta and is left out.
- At most three posts a week, from confirmed news and cleared photos of our own, never AI pictures. News that is on Instagram already is not posted again.
- We found no public list of donation camps that may be read. The app suggests a place and a day from UPAY's own donors instead.

**Calls for proposals** (`src/grants.js`)
- Read every night: [NGOBOX](https://ngobox.org/grant_announcement_listing.php) (no robots file and no terms found on 26 Dec 2026, so ask them before the real start) and the [NGO portal of the Ministry of Tribal Affairs](https://ngo.tribal.gov.in/). On 26 Dec the list gave one call that fits: the Small Action Fund of the Embassy of Switzerland, until 1 Feb 2027. It was posted twice and is kept once.
- Left out: csr.gov.in, fundsforngos.org, HCL Foundation and NSE Foundation refuse programs; wcd.gov.in wants to be asked by mail first; SBI Foundation shows nothing without a browser. SBI Foundation and the ministry are asked about every year from a short list, `data/calls.json`.
- Kept only if it fits education, children, skills, women or health and is open to NGOs. Staff see who can apply in the words of the page, and decide.

**Patterns in donations** (`src/ideas.js`)
- Groups by first cause, first amount, way of giving, month, city and age. Compared: who gave again within a year, and who gives for which cause.
- Said only with at least 100 people on both sides, 5 points of difference and 3.5 standard errors, because many groups are compared. No pattern is a normal answer.
- It shows what happened, not why. The message never tells donors about their group. Consent, STOP and the 30 days count as always.
- **What somebody is asked for:** an invitation to a group names one of the ways to give from UPAY's donation page (`data/offers.json`, read by hand on 1 January 2027), the largest that is not more than this person usually gives, and a fitting day in the next 45 days. Companies that gave before get a question on Today, one a day, and only a person sends the message.
- **Birthday:** optional, adults only, on the donor's own page. It is used for a yearly greeting and for age groups of 20 people or more, is never sent to AI, and goes when the donor's data is deleted.

**Dues** (`src/dues.js`)
- Two messages at most, then a person calls. Any payment that fits closes the due, however it came in. STOP ends everything.
- Member fees from UPAY's [Financial Policy](https://upayngo.org/wp-content/uploads/2020/03/UPAY-Financial-policy-Rev-08_21Jan21.pdf), p. 40: ₹1,500 a year for general and ₹2,000 for life members, asked for from 1 March.
- Monthly giving is a reminder with a link, not an automatic debit. Nobody is charged by surprise.

**"Your donation has been used"** (`src/ledger.js`, `src/notice.js`)
- In each fund the oldest donation is used first. All money lies in one account, so nobody can trace a single note; the rule makes the answer the same every time. We say "it supported", never "it bought".
- One in five of these donors, picked by chance, hears it about three months later, so the app can measure whether the message helps. It says "too early" until the groups are large enough.

**Donors and money**
- A donation counts only after a signed Razorpay message, a bank entry, or a member of staff who has the slip. A correction never overwrites: the old entry stays as cancelled.
- Two separate choices for donors: news, and requests. At most one request in 30 days. From ₹50,000, for foreign donations and for companies, a person takes over.
- Bills that staff and volunteers paid themselves: photo on WhatsApp, a yes from somebody else, payment by accounts as always, and the line stands in the expenses. Nobody decides about their own bill, and the autopilot never answers. Without a bill only up to ₹1,000, as in UPAY's Financial Policy. The picture is read on our own computer; with the word "bill" it never goes to an AI service.
- The same picture is refused. The same amount, day and centre is a warning, because two volunteers can really buy the same thing. A bill that also stands in the centre's monthly sheet is counted once.
- Left out on purpose: paying from the app, advances, a claim form on a web page, and a link to UPAY's own claim portal, whose format we do not know.
- Joining two records can be undone. After a donation in memory of someone, no request goes out for 90 days.

**AI**
- It writes report texts, sorts unclear messages, and reads paper reports. It never sees donor names, phone numbers, PAN, UPI IDs or payment screenshots. It cannot pay, send or delete.
- Exception: the photo of a paper report goes to Groq as it is, because handwriting needs it. Off until the admin allows it.

**Security and privacy**
- Four roles. Only Accounts can open a PAN, not even the admin; each look is recorded. Two-step sign-in, encrypted PANs, photo links that expire, daily backups, a log of changes.
- One donor's data can be copied or deleted from their page. Donations stay, without the person, because the law wants the accounts kept.
- On WhatsApp, staff are recognised by their number. Photos of children are never sent there; they are checked in the app.

## 4. Questions for UPAY, and what we assume until they answer

| Question | We assume | If the answer is different |
|---|---|---|
| One real monthly expense sheet, names removed | The columns of Form 1 in the Financial Policy: budget head, item, amount, voucher | C adds the column names |
| Does the treasurer agree to "oldest donation first"? | Yes. It is the usual way to count stock that is mixed | The rule sits in one place, `allocate()` in `src/ledger.js` |
| Which budget head belongs to which cause? | Center Operations and most others to Child Education; offices, audit, publicity and training to running costs | Change it under **Settings → Which donations pay for which budget head** |
| Money received before 1 April 2026 | Not in the list, and every page says so | Add an opening balance per fund |
| First-time donors last year, and how many gave again | 18.9%, the US figure for 2025 | It goes into the slides |
| Hours for one quarterly report today | Unknown | It is our "before" number |
| Payments a month without a name, and who finds the donor | Many; one accounts person | It is our second "before" number |
| Who looks for new companies, and how? | Nobody has a list with next steps | We change the questions |
| Members, and how many paid last year | Unknown | Drop the member list on the page Today |
| 80G number | UPAY's site says 50% deduction and shows the renewed papers of 2026. Receipts say nothing yet | Set `ORG_80G_NO`; receipts then mention the yearly certificate, and donors can add their PAN |
| Fields of the offline form | Date, name, phone, email, amount, mode, cause, centre, collected by, deposited by, reference | The import recognises similar column names; C tests their file |
| Real exports from Razorpay, the bank, and GiveIndia or GiveDo | Common column names; only our own samples were tested | C tries them and adds missing column names |
| Parent consent for photos | **Not collected**, so photos with children stay blocked | Record it per child code or per photo |
| FCRA status | Not available: foreign donations go to staff before any payment | UPAY decides |
| Funding targets by centre | None | Enter them in **Settings** |
| Razorpay rate | 2% + GST as listed, and 0.2% more for payment links | Update the cost slide |
| Staff member for 3 January | Not named yet | |

## 5. Demo, about 5 minutes

**Before:** run `npm run seed` on the same day (all dates start from today), then `npm run demo-data`. One screen with the page Today, one phone with WhatsApp. For the judge's own phone use `npm run demo-data:public`.

1. **Problem (30 s).** "UPAY's work is on its website and Instagram. Donors, companies and new people hardly hear of it, because somebody would have to write, send and check all of it."
2. **Going out next (75 s).** As `fund`: the report, a request, a post with its photo. Open one. "The team saw this on WhatsApp. If nobody says stop, it leaves tomorrow." Stop one, send another now.
3. **What worked (45 s).** "One in ten was not asked. This request brought more than luck; this one we do not know yet." Say that the result is built into the demo.
4. **A company (60 s).** ICICI Foundation: their own sentence, read from their page on 26 Dec 2026. **Make the proposal**: a Word file that answers it, with our centres, events and the real cost of a child's month.
5. **New donors (30 s).** Type *How did donors find us?* and *plan an advert*. The camp suggestion comes as a question.
6. **Only a person can decide (30 s).** A complaint, and a bank transfer with only a name. One tap.
7. **Close (30 s).** Test months: with Razorpay, 36 of 300 payments needed a person in month 1, 8 in month 3, none was booked to the wrong person. Cost, and the pilot.

**Say it openly:** people and money in the demo are made up; the centres, the causes and the website news are real. The test months are our own simulation.

If the internet fails, everything above works without it. Try to approve a report with a child's name in it: it is refused.

## 6. Evidence and numbers for the deck

### What trials found (chance decided who got the message)

| Message | People | Gave again |
|---|---|---|
| ["Thank you", by telephone](https://www.aeaweb.org/articles?id=10.1257/app.20210068) | 500,000 new donors, USA | No change. Experts had expected +80% |
| ["It has been used"](https://pubmed.ncbi.nlm.nih.gov/32978984), first-time blood donors, Thailand | 2,540 | **+31%** (likely range 6 to 63%) |
| "It has been used", [Austrian Red Cross](https://www.uni-hamburg.de/en/newsroom/presse/2023/pm76.html) | about 75,000 | **+10%**, more among experienced donors |
| Same paper, German Red Cross, inactive for 2 years or more | 16,000+ | **+11%** |
| "It has been used", [Denmark](https://pubmed.ncbi.nlm.nih.gov/31837032) | 20,365 | **+3.6%**, and +6.5% in the evening |
| "It has been used", [Italy, regular donors](https://doi.org/10.1016/j.jebo.2020.04.014) | 8,591 | **−6.9%** |

**Say this too:** all but the first are about blood, not money. So we do not promise a number for UPAY. We measure it.

**For money the answer is open.** The best-known figure looked too good, so we checked it ourselves.

1. **The known figure.** [Althoff and Leskovec](https://arxiv.org/abs/1503.02729) followed 470,000 first-time donors on DonorsChoose, a US website where teachers ask for school material. Of those who had found the project themselves, 26 to 35% gave again after a letter about what the donation did, and 23% without one (figure 11).
2. **Our look at the same website.** It once published [all its donations](https://web.archive.org/web/20160306211440/http://data.donorschoose.org/open-data/overview/) (4.6 million until August 2015, DonorsChoose.org, CC BY-NC 3.0). Within a year 13.8 of 100 first-time donors gave again when the teacher sent the package with this letter, and 9.1 when not. But 38% of those second donations came **before** the package was sent. And donations to other teachers' classes were almost the same: 6.9 and 6.6 of 100. So the difference says more about the teachers than about the letter.
3. **A fair comparison.** 348,776 first-time donors whose projects were funded in the same week: some had the package, the others were still waiting for it.

| Second donations in the 8 weeks after the package | Against donors still waiting |
|---|---|
| To another teacher's class (chosen beforehand as the result that counts) | **7% fewer**, likely range 16% fewer to 3% more: no clear effect |
| To any class | 8% more, likely range 0 to 16% more |

`npm run letter-test` repeats all of this. The method was fixed before the first result; only the count in point 2 was added afterwards, to explain it. Smaller groups point both ways (package also sent home by post: 17% more, only online: 15% fewer), so we conclude nothing from them. In [three small experiments with 881 people](https://www.sciencedirect.com/science/article/pii/S0022103125000010) news of the real effect did raise repeat giving.

**What follows:** no promise of more money. One donor in five is left out by chance, and the app counts who comes back. If nothing changes, UPAY still has its reports without typing anything twice.

### Before and after

| | Before | After |
|---|---|---|
| Can a donor see whether the donation was used? | No | Yes, a page for every donation since 1 April |
| Last public list of fund use | 2018-19 | Last approved month |
| Papers for one cash donation | Four: log, deposit record, slip, receipt | One sentence |
| Quarterly report | By hand (hours: ask UPAY) | Written by the app from four sources, then read by a person |
| Who is behind a UPI ID | Looked up again every month | Asked once |
| Events typed again by coordinators | All | None |
| First-time donors who give again the next year | [18.9%](https://bloomerang.com/nonprofit-glossary/donor-retention) (USA, 2025; UPAY's own figure to come) | 19.6%, 20.8% or 24.8%, if money donors react like the blood donors in Denmark, Austria or Thailand |
| Extra a year per 10,000 first-time donors who would give ₹1,500 each | | ₹1.0, ₹2.8 or ₹8.8 lakh, for about ₹10,200 of messages |

The first rows can be shown live. The last two are estimates.

**How many donors a fair answer needs:** the app compares after 90 days, and within a quarter only about [7 of 100](https://thenonprofittimes.com/?p=217097) first-time donors give again (USA). To prove +31% on that takes about 7,800 donors (1,570 left out, 6,270 told), and +10% about 68,000. A small NGO will not see a clear answer in one quarter, and the app says so.

**Take care with this figure:** newer US reports also say 11.3%. That counts only donations from January to June 2026, not a whole year.

### Our own tests

- **Test months** (`npm run test-month`, 300 made-up payments a month, 15% cash): **113 needed an answer in month 1, 52 in month 2, 48 in month 3.** Taps fell from 245 to 115. None was booked to the wrong person; 8 of 900 made a second record of a donor we knew; staff can join the two on the donor's page. The shares of the payment ways are our assumption, so this shows that the app learns, not how UPAY's months will look. The test also found three faults in our own app, which are repaired.
- **Speed with 30,000 donors and 78,000 donations, on a laptop:** next question 0.1 s, search 0.04 s, an answer about numbers 0.1 to 0.4 s, the first look at Today about 2 s.
- **Donor model on public data:** 95,412 people, 4,843 gave. Tested 20 times on 30% held back. Writing only to the 60% the model picks left on average 28% more money after postage than writing to everyone (single tests: 13% to 59%), better in 20 of 20. **Say this too:** the gain came from saving $0.68 per letter. At WhatsApp prices there was no gain.
- **“It has been used” on 4.6 million real donations:** no clear effect on first-time money donors, see above.
- **UPAY's website, read once for real:** 37 centres, 1,734 children, 2 posts with facts.

### Costs

Only bills that really come, with a published price. These are the costs of running the app. All amounts are with 18% GST, $1 = ₹93.53 (31 December 2026), prices read on 1 January 2027.

| One month, 10,000 donors | Price of the provider | How many | ₹ a month |
|---|---|---|---|
| WhatsApp: news, reports, reminders | ₹0.8631 a message ([Meta's rate card for India](https://developers.facebook.com/docs/whatsapp/pricing), from 1 October 2026) | 24,000 a year: "has been used" to 10,000 donors, four reports to 3,000, 2,000 reminders | 2,037 |
| WhatsApp: receipts and replies | ₹0.115 a message, 1,000 replies a month free (same rate card) | 10,000 receipts a year, 2,000 replies a month | 249 |
| Server in Mumbai with 2 GB | [$12 a month](https://aws.amazon.com/lightsail/pricing/) | 1 | 1,324 |
| AI, paid plan | [$0.33 to $4.00 a million tokens](https://console.groq.com/docs/models) | 67 million a year cost about ₹369 a month; the whole limit of $5 is in the price, see below | 552 |
| Backup copy outside the server | [$0.05 a GB](https://aws.amazon.com/lightsail/pricing/) | 20 GB | 110 |
| **Together** | | | **4,272, about ₹4,300** |

That is ₹51,300 a year. The prices are published, the numbers of messages are our assumption. Messages cost ₹2.74 a donor and year, the rest ₹23,800 a year. With 30,000 donors it is about ₹9,700 a month: three times the messages, an AI limit of $10, the same server.

**Not in the amount:**

- Razorpay's fee, [2% + GST](https://razorpay.com/pricing) of each payment, no set-up and no yearly fee. Payment links cost 0.2% more. A UPI QR into UPAY's own account costs nothing.
- Time of people: joining the old lists, connecting the accounts, training. We give no price, because nobody can know it before seeing the real lists.
- One security test from outside. We advise it before real donor data goes in. One supplier lists [₹25,000 to ₹60,000 for a small web application](https://www.wattlecorp.com/vapt-cost-in-india/).
- A web address: a part of upayngo.org is enough, for example donate.upayngo.org.

**AI, tokens in and out.** The heavy case for a year: every donor reply goes through AI, and every report is written twice. Payments, receipts, matching and counting are plain code and use no tokens.

| Job | Requests a year | Tokens in, each | Tokens out, each | $ a year |
|---|---|---|---|---|
| Donor replies, all of them | 24,000 | 900 | 400 | 13.94 |
| Photos and paper reports | 2,100 | 2,300 | 1,200 | 13.94 |
| Company pages for new funding | 3,000 | 3,000 | 500 | 4.04 |
| Updates from 46 centres | 7,200 | 450 | 450 | 3.37 |
| Quarterly reports, two tries | 800 | 6,000 | 1,500 | 2.44 |
| Questions of the staff | 3,650 | 450 | 350 | 1.45 |
| Facts from website and Instagram posts | 1,000 | 1,500 | 400 | 0.78 |
| Captions and requests | 400 | 500 | 400 | 0.18 |
| **Together** | 42,150 | 46.8 million | 19.9 million | **40.1** |

Texts use `gpt-oss-120b` at [$0.33 and $0.71 a million tokens](https://console.groq.com/docs/models), in and out, photos `qwen3.8-27b` at $0.80 and $4.00 ([2,048 tokens a photo](https://console.groq.com/docs/vision)). The input was counted with the model's own tokenizer on the requests the app really builds, with room for more answers and records. The output is a high estimate, because thinking is billed too and no real key was used yet. $40.1 is ₹369 a month with GST. In the price stands the whole limit of $5 a month, ₹552; beyond it, fixed texts take over. The free plan is only for trials: 100 requests a day are too few for about 115.

**Return in the example:** ₹1.0 to ₹8.8 lakh of extra donations against ₹51,300 of yearly costs, so ₹1.9 to ₹17 for every ₹1. With the smallest effect it pays for itself from about 3,300 first-time donors a year, with the middle one from about 1,000. An estimate, not a promise: if money donors do not react like blood donors, it is ₹0.

## 7. Situations

| Situation | What happens now |
|---|---|
| Payment from an unknown UPI ID | One question with likely people; the answer is remembered |
| Bank entry with no clue | Waits for the statement, which names more payers than the SMS; then "Nobody knows" is an answer too |
| Two people claim one payment | A question, never an automatic match |
| Wrong match | **Not right** or *undo*: the payment becomes a question again, and a donor who already has the receipt gets a short apology |
| Volunteer banks cash of several donors in one sum | Matched when the sum fits, otherwise a list to tick |
| Cash is with a volunteer for five days | A question: is it in the bank? |
| Same webhook, sheet or statement twice | Ignored |
| Paid, but webhook late | The server asks Razorpay itself |
| Payment fails or is refunded | The donor is told once, totals are corrected |
| Cause missing | The app asks the donor, not the staff |
| Expense line was wrong and donors were told | Only donors whose text is no longer right get a short correction |
| A centre sent no facts | Its donors get the honest report about all centres |
| Child's face or name | Blocked without recorded consent |
| Accident or illness | The office is told; it stays out of reports until cleared |
| WhatsApp group not switched on | Not read, not even opened |
| STOP | Ends news, requests and reminders at once; receipts still go |
| Not on WhatsApp | Email if set up, otherwise a question for staff |
| Company says no | It is never asked again |
| Staff phone lost | Admin removes the number; from then on it is a stranger |
| Nobody answers for a week | The questions wait; receipts and reminders go on |
| Hidden instructions in a message, a file or on a web page | Treated as text; AI has no power to pay, send or delete |
| WhatsApp, AI or the website down | Donate page and email; fixed texts; the other sources |

**Answers for judges**
- *Is this only a chat bot?* No. Most work happens without any chat: matching, receipts, reminders, reports. The chat is the shortest way to ask staff.
- *What if AI is wrong?* It never decides about money or people. Code checks its numbers and names. What fails becomes a question; the rest is shown to the team a day before it leaves.
- *Where is AI used?* It reads posts, photos, paper reports, CSR pages and unclear messages, and writes reports, requests and posts. Matching payments, consent, the prediction who gives again and the comparison are plain code and statistics.
- *Is it really automatic?* With money by Razorpay, yes: in our test months 8 of 300 payments needed a person in month 3. Complaints, large donors, companies and children's photos stay with people on purpose.
- *What if WhatsApp blocks the number?* A linked number is not the official way, so we use only a spare one. The official Cloud API is built in; only the reading of groups needs a linked number.
- *Is it legal to read the groups?* The admin chooses each group, and the members are told. Only facts about activities are kept, without names. UPAY should put this in its privacy notice.
- *How do you know my ₹500 bought these books?* We do not, and we do not say so. The oldest donation in a fund is used first, and we say what it supported.
- *Does the report bring donors back?* We promise no number. For blood donors it did in large trials; for money our own test on 349,000 first-time donors showed no clear effect (section 6). The saved work does not depend on it.
- *Why not Salesforce or an Indian donor CRM?* They store what staff type. UPAY can keep its present tools; we read their files.

## 8. Notice to the dataset's owners

Its terms ask for a note with the results, and we must not name the charity in the data; say "a national veterans organization".

> To: iparsa@epsilon.com, khowes@epsilon.com
> Subject: Use of the KDD-Cup-98 data set in a student project
>
> Dear Ismail Parsa, dear Ken Howes,
>
> As the terms of the KDD-Cup-98 data set ask, we would like to tell you that we used it in a student project about donor retention for a non-profit.
>
> We trained a logistic regression on six features (time since the last donation, number of donations, recent donations, average donation, time since the first donation, and how overdue the next donation is) and tested it on 20 random splits with 30% held out. Mailing the 60% of people with the highest expected value left on average 28% more after postage than mailing everyone (single splits: 13% to 59%). The area under the ROC curve was 0.60.
>
> We refer to the source only as "a national veterans organization". We can send you our presentation once it is finished.
>
> Kind regards

## 9. Not built

Automatic monthly debits (AutoPay), a stock register for goods, voice notes, a link or QR code for each campaign, a mobile app, automatic mails to companies, paid adverts, posts on Facebook, X or LinkedIn, and filing of tax forms. Accounts downloads the year-end list with PANs and fills the form from it.
