# Decisions for the UPAY donor platform

26 December 2026. This settles the open points of "UPAY donor platform: final build plan" for Track 2 of Samadhan 26-27. Everything marked *assumed* changes when UPAY answers. The slides and the document for the 8 deliverables are in the folder `submission`, next to this one.

## 1. The main decisions

| Open point | Decision | Why |
|---|---|---|
| What makes us different? | **"Your donation has been used."** Every donor tool stops at "Thank you". Ours tells donors when their donation was used, where and for what, and measures whether that brings them back. | In large trials a thank-you alone changed nothing, and "it has been used" brought 4 to 31% more people back (section 6). We found no tool that does this automatically for ordinary donors (vendor pages only). |
| Where do the facts in reports come from? | **From what UPAY already writes once:** the monthly expense sheet of the centres, and the news and centre pages on its website. | No coordinator types an event a second time. The website alone is not enough: its last posts are from September 2026, so nothing on it covers October to December. |
| Voice notes | **No.** Typed updates in Hinglish stay as an extra, not as a duty. | Less cost, fewer mistakes. |
| Tech stack | **Our own DaanSetu Pay app, extended:** Node.js, one program, one SQLite file. | One thing to run and one file to back up. It is fast with 30,000 donors (section 6). |
| What does "standalone" mean? | **We never touch UPAY's live systems. We read their files:** Razorpay, bank, offline form, GiveIndia, GiveDo, expense sheets. | No access to ask for, and no "another isolated database". |
| Deadline | **5 January 2027** (*assumed*). No new features after 2 January. UPAY test on 3 January. | The full loop works today, so the time goes into real keys, real files and rehearsal. |
| Roles | **A** WhatsApp and payments, **B** AI and texts, **C** staff test and demo, **D** data and deck | Tasks for each are in section 2. |

## 2. What each of us does next

| Who | Until | Task |
|---|---|---|
| D | 27 Dec | Send UPAY the questions in section 4. The two that matter most: **one real monthly expense sheet** (names removed), and **how many first-time donors gave again**. |
| D | 27 Dec | Send the notice about the public dataset (section 8). |
| A | 27 Dec | Razorpay test keys and webhook. Meta test number, webhook and the six message templates (texts are in the README). Set the WhatsApp account to rupees: from 1 January 2027 Meta no longer delivers for Indian businesses with accounts in another currency. |
| B | 28 Dec | Claude key in `.env`. Draft one report and one proposal with it and compare them with the template versions. Note the real cost. |
| D | 29 Dec | Import UPAY's real sheet. If a column is not recognised, add its name to `COLUMNS` in `src/ledger.js`. |
| A | 30 Dec | Run the whole loop once with the real test accounts. So far they were only simulated. |
| B | 30 Dec | Check **Settings → Verified answers** with UPAY. The four in the demo come from UPAY's own pages. |
| C | 3 Jan | 30-minute test with one UPAY staff member, using the staff guide. Write down where they hesitate, and how long one report takes by hand and here. |
| All | 4 Jan | Fill in team name and members on slide 1. Rehearse twice and record the backup video. |

## 3. Choices made while building

**Which donation paid for what** (`src/ledger.js`)
- One rule, shown to everyone: **in each fund the oldest donation is used first.** All money lies in one account, so nobody can trace a single note. The rule makes the answer the same every time.
- Money for one cause or one centre never pays for another. Running costs are paid only from "Where needed most". Corpus money and membership fees stay out.
- No donation pays for something bought before it came. No rupee counts twice. A refund or a corrected line frees the money again.
- The sheet's own text never reaches a donor. Donors read one of our plain labels ("notebooks and books", "room rent"), so a name typed in a sheet cannot leak.
- A line that cannot be read is listed with the reason, never dropped in silence. The same sheet twice changes nothing.
- The list starts on 1 April 2026. Money carried over from before is not in it.

**The message "has been used"** (`src/notice.js`)
- One approval a month covers everyone. Code writes the text, not AI, and it never asks for money.
- It says "it supported", never what each rupee bought.
- It goes to donors who agreed to news and had not given in the 12 months before this donation. **Regular donors are left out, because the trials disagree about them:** in Italy regular donors gave less often afterwards, in Austria experienced donors gave more often.
- **One in five is left out by chance** and told about three months later. Both groups get the same reports and the same requests. After 90 days the app compares who gave again.
- It says "Too early to say" until the groups are large enough, and it stops with a warning if the message does harm.

**News from the website** (`src/website.js`)
- Once a day the app reads the public WordPress pages and posts. Staff tick the sentences a report may use. They are quoted word for word, with the link.
- Possible names must be confirmed as "not a child's name". Sentences about one person's life or health are never offered.
- Instagram and Facebook are left out: reading them properly needs UPAY's own login.

**Money**
- Razorpay payment links are used as soon as its keys are set. Without them, donors pay by UPI QR and the bank's SMS confirms it, at no cost.
- A donation counts only after a signed Razorpay message, a bank entry, or a member of staff who has seen the money. Donations on the offline form wait for their bank entry and get a receipt number only then.
- A correction never overwrites. The old entry stays as cancelled, and the new one gets a new receipt number.
- Imports never thank past donors by themselves. Staff can tick a box to do it.

**Donors**
- Two separate yes-or-no choices: news, and requests for support. "Receipts only" is remembered and not asked again.
- Joining two records can be undone. If the two gave different answers about messages, "no" wins.
- After a donation in memory of someone, the chat does not mention giving again, and no request goes out for 90 days.
- From ₹50,000, for foreign donations and for companies, a person takes over before any payment.

**Reports and documents**
- One report per donor per quarter, from the centre or cause they gave to. The newest donors get theirs first.
- A draft cannot be approved while it has a number that is not in the records, a known child's name, or a claim such as "all the children".
- Name, amount, date and cause are filled in by code, never by AI.
- The statement for a company is marked "draft for the accountant". Only a chartered accountant can sign a utilisation certificate.
- The proposal uses what one child's month really cost in the last three months, not a guess.
- A photo without recorded consent is never used. If the coordinator says there is no consent, it is deleted at once.

**AI**
- It drafts reports and requests, picks useful sentences from the website, and reads unclear messages. Staff approve everything it writes. Without a key, fixed templates do the work.
- It never decides about money, and it never sees phone numbers, emails, PAN or known child names.
- Matching payments to donors, and donations to expenses, uses plain rules with a visible reason.

**Security**
- Only Accounts can open a PAN, not even the admin. Each look is recorded.
- Two-step sign-in for every account (each person switches it on), private photo links that expire, daily backups, and a log of changes.

**The donor model**
- It is a logistic regression inside the app. It gives the same results as scikit-learn.
- Percentages stay hidden until at least 50 donors gave in each of the last two quarters. Until then rules decide (new, loyal, at risk, lapsed).
- Loyal donors are never asked automatically.

## 4. Questions for UPAY, and what we assume until they answer

| Question | We assume | If the answer is different |
|---|---|---|
| One real monthly expense sheet, names removed | The columns of Form 1 in the Financial Policy: budget head, item, amount, voucher | D adds the column names |
| Does the treasurer agree to "oldest donation first"? | Yes. It is the usual way to count stock that is mixed | The rule sits in one place, `allocate()` in `src/ledger.js` |
| Which budget head belongs to which cause? | Center Operations and most others to Child Education; offices, audit, publicity and training to running costs | Change it under **Settings → Which donations pay for which budget head** |
| Money received before 1 April 2026 | Not in the list, and every page says so | Add an opening balance per fund |
| First-time donors last year, and how many gave again | 18.9%, the US figure for 2025 | Move the sliders on **Growth** |
| Hours for one donor report today | Unknown, so the dashboard says "unknown" | Enter the minutes in **Settings**; it then shows the hours saved |
| 80G number | UPAY's site says 50% deduction and shows the renewed papers of 2026. Receipts say nothing yet | Set `ORG_80G_NO`; receipts then mention the yearly certificate, and donors can add their PAN |
| Fields of the offline form | Date, name, phone, email, amount, mode, cause, centre, collected by, deposited by, reference | The import recognises similar column names; D tests their file |
| Real exports from Razorpay, the bank, and GiveIndia or GiveDo | Common column names; only our own samples were tested | D imports them and adds missing column names |
| Parent consent for photos | **Not collected**, so photos with children stay blocked | Record it per child code or per photo |
| FCRA status | Not available: foreign donations go to staff before any payment | UPAY decides |
| Funding targets by centre | None | Enter them in **Settings** |
| Razorpay rate | 2% + GST as listed, and 0.2% more for payment links | Update the cost slide |
| Staff member for 3 January | Not named yet | |

## 5. Demo, about 5 minutes

**Before:** run `npm run seed` on the same day (all dates start from today), then `npm run demo-data`. Open the donate page on one screen and the staff pages on the other. For the judge's own phone use `npm run demo-data:public`.

1. **Problem (30 s).** UPAY's Ethics Policy promises donor utilisation reports every quarter. The last fund-use list on its website is for 2018-19. A donor cannot see whether a donation was used.
2. **Donate (45 s).** The judge gives ₹500 for **Women Empowerment** on the donate page and ticks **Send me short reports**. As `accounts`, press **Mark paid** under **Donations → Payment requests**. The judge opens **See what your donation does**: "Waiting. In this fund it usually takes about 23 days."
3. **The sheet (45 s).** On **Imports**, choose `samples/4-expense-sheet.xlsx` and this month. 118 lines are read, and more than 500 donations are now used up. One line is not counted, because no centre has that name: nothing is dropped in silence. The judge reloads the page: **Used**, with centre and reason.
4. **One approval (45 s).** On **Money used**, open the month. Read out who is told, who is left out by chance, and why regular donors are left out. Press **Approve and tell**. The message is on the donor's page. Open `/funds`: the public list continues where the old one stopped.
5. **Does it work? (45 s).** Show the comparison: "Too early to say". Then **Growth**: five trials, our own test on money donations (no clear effect, say it), and the three buttons.
6. **Reports (45 s).** Tick one sentence from UPAY's own website. Download the Donor Utilisation Report and open it in Word.
7. **Close (30 s).** Cost, and the two-month pilot.

**Say it openly:** people and money in the demo are made up, centres and causes are real. One donor in five is left out by chance; the demo starts with donor numbers that are not. The donation is used at once because this fund has few donations waiting. In Child Education it takes longer.

If the internet fails, everything above works without it. Only the judge's phone needs it. The expense sheet counts once per seed, so seed again before each rehearsal.

**Extra, if a judge asks:** a WhatsApp chat (*500 for education*), typed field updates (*aaj 42, no, 24 bachche aaye*), the three other sample files (the deposit of ₹1,700 is two cash donations), the donor model.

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
| Quarterly utilisation report | By hand (hours: ask UPAY) | A Word file from the sheets, made in under a second, then read by a person |
| Events typed again by coordinators | All | None |
| First-time donors who give again the next year | [18.9%](https://bloomerang.com/nonprofit-glossary/donor-retention) (USA, 2025; UPAY's own figure to come) | 19.6%, 20.8% or 24.8%, if money donors react like the blood donors in Denmark, Austria or Thailand |
| Extra a year per 10,000 first-time donors who would give ₹1,500 each | | ₹1.0, ₹2.8 or ₹8.8 lakh, for about ₹10,200 of messages |

The first four rows can be shown live. The last two are estimates.

**How many donors a fair answer needs:** the app compares after 90 days, and within a quarter only about [7 of 100](https://thenonprofittimes.com/?p=217097) first-time donors give again (USA). To prove +31% on that takes about 7,800 donors (1,570 left out, 6,270 told), and +10% about 68,000. A small NGO will not see a clear answer in one quarter, and the app says so.

**Take care with this figure:** newer US reports also say 11.3%. That counts only donations from January to June 2026, not a whole year.

### Our own tests

- **Speed with 30,000 donors and 78,000 donations, on a laptop:** reading the sheet 0.3 s, approving the month 0.3 s, Word report 0.2 s, public page 0.04 s, slowest staff page 0.6 s.
- **Donor model on public data:** 95,412 people, 4,843 gave. Tested 20 times on 30% held back. Writing only to the 60% the model picks left on average 28% more money after postage than writing to everyone (single tests: 13% to 59%), better in 20 of 20. **Say this too:** the gain came from saving $0.68 per letter. At WhatsApp prices there was no gain.
- **“It has been used” on 4.6 million real donations:** no clear effect on first-time money donors, see above.
- **UPAY's website, read once for real:** 37 centres, 1,734 children, 2 posts with facts.

### Costs

**First year, our estimate:** old donor records brought in and cleaned ₹60,000, security and privacy test from outside ₹50,000, fitting to real sheets with Hindi texts and 3 pilot centres ₹45,000, training and 3 months of help ₹45,000, running costs ₹42,000, connecting the real accounts ₹40,000, reserve ₹28,000. **Together ₹3,10,000**, inside the ₹2.5 to 3.5 lakh of the problem statement. Our own time is not charged.

| After that | A year, for 10,000 donors |
|---|---|
| Server in Mumbai with 2 GB ([$12 a month](https://aws.amazon.com/lightsail/pricing/)) with GST | about ₹15,800 |
| "Has been used", one per donor at ₹1.02 ([Meta's rate for India](https://www.freepressjournal.in/tech/how-much-does-india-have-to-pay-for-whatsapp-messages-from-october-1), ₹0.8631 + GST) | ₹10,200 |
| Four quarterly reports to 3,000 donors | ₹12,240 |
| Acknowledgements at ₹0.14 | ₹1,360 |
| AI drafts, our estimate | under ₹2,000 |
| **Total** | **about ₹42,000, or ₹3,500 a month** |

Payments cost [2% + GST on Razorpay](https://razorpay.com/pricing), and 0.2% more for payment links. A UPI QR into UPAY's own account costs nothing. Rate used: $1 = ₹92.89 (24 December 2026). With 30,000 donors it is about ₹90,000 a year, because there are three times as many messages.

**Return in the example:** ₹1.0 to ₹8.8 lakh of extra donations against ₹42,000 of running costs, so ₹2.4 to ₹21 for every ₹1. With the smallest effect it pays for itself from about 2,300 first-time donors a year, with the middle one from about 700. An estimate, not a promise: if money donors do not react like blood donors, it is ₹0.

## 7. Situations

| Situation | What happens now |
|---|---|
| Amount or cause unclear | One question with buttons; "Where needed most" is always there |
| Link opened but not paid | One reminder after 3 hours, then it expires after 24 hours |
| Paid, but webhook late | The server asks Razorpay itself every few seconds |
| Same webhook or same sheet twice | Ignored |
| Payment fails or is refunded | Donor is told once, totals are corrected, the money of a refunded donation is free again |
| Refund after "has been used" was approved | The message is not sent; the donation's page says "Refunded" |
| Expense line was wrong and donors were told | Staff change the line. Only donors whose text is no longer right get a short correction |
| Voucher comes again with another amount | Not counted; staff are told which line to take out first |
| Centre in the sheet is unknown, or a date is in the future | The line is listed with the reason |
| Donor's own words for a purpose ("Joy of Giving") | The donation waits until Accounts says once what it means |
| Paid from a relative's UPI | Donation stays with the donor who asked; the payer is noted for tax review |
| Cash paid in by a staff member | Linked to the offline form, stays cash |
| Bank entry with no clue | "Unknown sender" until a person decides |
| AutoPay fails or is cancelled | Staff note it on the donor's page and write personally |
| Foreign donor, company, very large donation | A person takes over |
| Donation in memory of someone | Dedication on the receipt, quieter thank-you, no request |
| Two people share a phone | Shown as a hint; staff decide |
| One person with two numbers | Join the records, with undo |
| Donor wants to be anonymous | Marked on the donor's page. There are no public donor lists, and no donor is named in anyone else's report |
| STOP | Ends news and requests at once; receipts still go |
| Not on WhatsApp | Email if set up, otherwise a task for staff |
| Unclear update, or "42, no, 24" | The chat asks for the missing part, and the coordinator confirms |
| Update from an unknown number | Refused |
| Website down | The old news stays; staff see "Not reached" |
| No sheet and no news from a centre | Its donors get the honest report about all centres |
| Accident, illness or few children | Office is told; stays out of reports until cleared |
| Child's face or name | Blocked without recorded consent |
| Sponsored child leaves | Task: staff write to the donor personally |
| Wrong report already sent | Sending stops, everyone who has it gets the correction |
| Hidden instructions in a message or on a web page | Treated as text; AI has no power to pay, send or delete |
| WhatsApp, AI or Razorpay down | Donate page and email; templates and buttons; UPI QR if one is set |

**Answers for judges**
- *How do you know my ₹500 bought these pads?* We do not, and we do not say so. All donations lie in one account. The oldest donation in a fund is used first, and yours was next.
- *Is this proven for money?* No. Large trials showed it for blood donors. For money we tested it ourselves on the public donations of a US website: 349,000 first-time donors, no clear effect. So we promise no number. One in five is left out by chance, and the app says "too early" until the numbers are large enough.
- *Then why build it?* UPAY's own ethics policy promises donors a use report every quarter, and today no donor can see one. Our message costs about ₹1 per donor. The reports, the matching and the saved typing do not depend on it.
- *Why AI?* To write drafts and to find useful sentences. Which donation paid for what is arithmetic, so there is no AI in it.
- *Can a donor have their data deleted?* Not with one button yet. The law asks for it [from May 2027, within 90 days](https://static.pib.gov.in/WriteReadData/specificdocs/documents/2025/nov/doc20251117695301.pdf). It is planned for weeks 7 and 8 of the pilot.
- *What if UPAY sends no sheet?* Then nothing is claimed. The donation's page says "Waiting".
- *Why not Salesforce or Bloomerang?* They keep records and send thank-yous well. None of their pages describes telling each donor when the donation was used. UPAY can also keep its present tools: we read their files.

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

A copy or the deletion of one donor's data on request (planned, see above), voice notes, reading Instagram or Facebook, ask-your-data chat, funding-gap alerts, slides made inside the app, AutoPay set-up inside the app, mobile app, reimbursements, badges, blockchain, and filing of tax forms. Accounts can download the year-end list with PANs and fill the form from it.
