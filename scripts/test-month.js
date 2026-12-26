// Three test months of 300 made-up payments each: how many need a person, how many taps that takes, and how often the app is wrong.
// The donors, the way they pay and the names banks write are assumptions (below), so this shows how the app learns. It does not predict UPAY's figures.
process.env.DB_PATH = ':memory:'; // never a real database
process.env.UPI_VPA ||= 'ngo@bank';
const { all, get, run, istDay } = await import('../src/db.js');
const { transport } = await import('../src/whatsapp.js');
const { importFile, recordPayment } = await import('../src/imports.js');
const { cards, answer, forgetCards } = await import('../src/cards.js');
const { say, saveCash } = await import('../src/box.js');
const { random } = await import('./random.js');

// The assumptions
const OLD_MIX = process.argv[2] === 'mixed'; // npm run test-month -- mixed: an NGO that gets most of its money straight into the bank and in cash
const EACH_MONTH = 300, WAY = OLD_MIX ? [['razorpay', 0.35], ['upi', 0.38], ['name', 0.08], ['nameless', 0.04], ['cash', 0.15]] : [['razorpay', 0.9], ['upi', 0.04], ['name', 0.02], ['nameless', 0.01], ['cash', 0.03]]; // name: a transfer that shows only a name; nameless: it shows nothing
const KNOWN = 0.6, REGULAR = 0.55, OTHER_NAME = 0.15; // already in the donor list; gives every month; the bank writes the name in another way
const VOLUNTEERS = ['Anita Rao', 'Rakesh Kumar', 'Sana Shaikh'], AMOUNTS = [251, 500, 501, 750, 1000, 1100, 1500, 2000, 2500, 5000];
const FIRST = 'Aarav Aditi Ajay Akash Amit Ananya Anil Anjali Arjun Asha Bhavna Chetan Deepa Dinesh Divya Farhan Gauri Harish Imran Isha Karan Kavita Kiran Lata Mahesh Manish Meena Mohan Neha Nikhil Nisha Pooja Prakash Priya Rahul Rajesh Rakesh Ravi Rekha Rohit Sachin Sanjay Seema Suresh Swati Usha Vijay Vikram'.split(' '), LAST = 'Agarwal Bansal Chauhan Das Desai Deshmukh Dutta Ghosh Gupta Iyer Jain Joshi Kapoor Khan Kulkarni Kumar Mehta Mishra Nair Pande Patel Patil Pawar Rao Reddy Shah Sharma Shinde Singh Sinha Thakur Tiwari Verma Yadav'.split(' ');

const rnd = random(26), pick = (a) => a[Math.floor(rnd() * a.length)], staff = { id: 1, login: 'accounts', name: 'Accounts', role: 'accounts', centre_id: null };
run("INSERT INTO staff(id, login, name, role, pass_hash) VALUES (1, 'accounts', 'Accounts', 'accounts', 'x')");
let ref = 640000000000, made = 0;
transport.send = async () => ({ id: `m${++made}` });

function newPerson() {
  const first = pick(FIRST), last = pick(LAST), n = people.length, phone = `919${String(100000000 + n * 7919).slice(-9)}`, way = (() => { let x = rnd(); return WAY.find(([, share]) => (x -= share) < 0)?.[0] ?? 'upi'; })();
  const bank = rnd() < OTHER_NAME ? pick([`${first[0]} ${last}`, `${last} ${first}`, first]) : `${first} ${last}`; // what the bank writes
  const p = { name: `${first} ${last}`, phone, way, bank: bank.toUpperCase(), vpa: `${first.toLowerCase()}.${last.toLowerCase()}${n}@okaxis`, regular: rnd() < REGULAR, amount: pick(AMOUNTS), id: null };
  people.push(p);
  return p;
}
const people = [];
for (let i = 0; i < 420; i++) { const p = newPerson(); if (rnd() < KNOWN) p.id = Number(run('INSERT INTO donor(name, phone) VALUES (?,?)', p.name, p.phone).lastInsertRowid); }

const truth = new Map(), root = (id) => get('SELECT coalesce(merged_into, id) AS id FROM donor WHERE id = ?', id)?.id, ownerOf = (key) => { const d = get('SELECT donor_id FROM donation WHERE gateway_id = ?', key)?.donor_id; return d && root(d); };
const tally = { taps: 0, typed: 0, asked: new Set() };
// Somebody who knows the right answer works through the questions, the way the buttons allow it.
async function answerAll() {
  for (let guard = 0; guard < 2000; guard++) {
    const list = cards(staff).filter((c) => c.id.startsWith('pay:') || c.id === 'older'), card = list.find((c) => c.options[0].id !== 'these') ?? list[0]; // whose cash it is comes before which cash was banked
    if (!card) return;
    if (card.id === 'older') { tally.taps++; await answer(card.id, 'unknown', {}, staff); continue; }
    const raw = get('SELECT * FROM raw_import WHERE id = ?', Number(card.id.slice(4))), key = raw.external_id, who = truth.get(key) ?? people.find((p) => p.phone === raw.phone), has = (id) => [...card.options, ...(card.rest ?? [])].find((o) => o.id === id);
    tally.asked.add(raw.id);
    if (has('these')) { const { ticks } = has('these'), on = ticks.filter((t) => t.on), mine = on.length ? on : ticks.filter((t) => t.more.endsWith(VOLUNTEERS.find((v) => raw.row_json.includes(v.toUpperCase())))), ids = mine.map((t) => t.id); tally.taps += 1 + (on.length ? 0 : ids.length); await answer(card.id, 'these', { ids }, staff); continue; }
    if (has('two') || has('one')) { tally.taps++; await answer(card.id, has('two') ? 'two' : 'one', {}, staff); continue; }
    if (has('yes') && !who) { tally.taps++; await answer(card.id, 'yes', {}, staff); continue; }
    if (has('no')) { tally.taps++; await answer(card.id, 'no', {}, staff); continue; }
    if (!has('nobody')) throw new Error(`No answer for: ${card.text} ${JSON.stringify(card.options.map((o) => o.id))} ${raw.row_json}`);
    if (!who || who.way === 'nameless') { tally.taps += 2; await answer(card.id, 'nobody', {}, staff); continue; }
    if (who.id && has(`donor:${who.id}`)) { tally.taps++; await answer(card.id, `donor:${who.id}`, {}, staff); continue; }
    tally.taps += 3; tally.typed++;
    await answer(card.id, 'someone', who.id ? { donorId: who.id } : { name: who.name, phone: raw.phone }, staff);
    who.id ??= root(get('SELECT donor_id AS id FROM raw_import r JOIN donation g ON g.id = r.donation_id WHERE r.id = ?', raw.id).id);
  }
  throw new Error('The questions do not end');
}

const results = [];
for (let month = 0; month < 3; month++) {
  Object.assign(tally, { taps: 0, typed: 0, asked: new Set() });
  const from = Date.now() - (3 - month) * 30 * 864e5, day = (n) => istDay(from + n * 864e5), givers = [...people.filter((p) => p.regular && rnd() < 0.9), ...people.filter((p) => !p.regular && rnd() < 0.18)].slice(0, EACH_MONTH), keys = [];
  while (givers.length < EACH_MONTH) givers.push(newPerson());
  const lines = [], cash = { n: 0, held: new Map() };
  for (const p of givers) {
    const on = Math.floor(rnd() * 24);
    if (p.way === 'razorpay') { const id = `pay_Test${String(++ref).slice(-10)}`; keys.push(id); truth.set(id, p); recordPayment({ id, status: 'captured', method: 'upi', currency: 'INR', amount: p.amount * 100, amount_refunded: 0, contact: `+${p.phone}`, email: 'void@razorpay.com', vpa: p.vpa, notes: { name: p.name }, created_at: Math.floor((from + on * 864e5) / 1000) }, 'razorpay'); }
    else if (p.way === 'cash') {
      const who = pick(VOLUNTEERS), read = (await say(`cash ${p.amount} ${p.name} ${p.phone.slice(2)} education`, staff)).cash;
      tally.typed++; tally.taps++; cash.n++;
      const id = get('SELECT max(id) AS id FROM donation').id ?? 0;
      saveCash({ ...read, amount: String(read.amount), collected: who, second: month > 0 }, staff); // all three months are typed on one real day
      for (const g of all('SELECT id FROM donation WHERE id > ?', id)) run('UPDATE donation SET received_at = ? WHERE id = ?', `${day(on)} 06:00:00`, g.id);
      cash.held.set(who, (cash.held.get(who) ?? 0) + p.amount);
    } else {
      const utr = String(++ref);
      keys.push(utr); truth.set(utr, p);
      lines.push([on, p.way === 'upi' ? `UPI-${p.bank}-${p.vpa.toUpperCase()}-HDFC0000001-${utr}-UPI` : p.way === 'name' ? `NEFT CR-SBIN0001234-${p.bank}-UPAY-${utr}` : 'BY TRANSFER', utr, p.amount]);
    }
  }
  for (const [who, rupees] of cash.held) lines.push([26, `CASH DEP ${who.toUpperCase()}`, '', rupees]);
  lines.sort((a, b) => a[0] - b[0]);
  importFile(Buffer.from(['Date,Narration,Reference,Withdrawal,Deposit,Balance', ...lines.map(([on, text, utr, rupees], i) => `${day(on).split('-').reverse().join('/')},${text},${utr},,${rupees}.00,${1e6 + i}.00`)].join('\n')), { source: 'bank' }, 'accounts');
  const alone = new Set(keys.filter((k) => ownerOf(k)));
  for (const k of alone) { const p = truth.get(k); if (!p.id && p.way !== 'nameless') p.id = ownerOf(k); }
  const wrong = [...alone].filter((k) => { const p = truth.get(k); return p.way !== 'nameless' && ownerOf(k) !== p.id; });
  // A second record of a donor we know is a different mistake than money booked to somebody else.
  const stranger = wrong.filter((k) => people.some((p) => p.id === ownerOf(k) && p !== truth.get(k)));
  await answerAll();
  const open = get("SELECT count(*) AS n FROM raw_import WHERE status IN ('review','unidentified')").n;
  results.push({ Month: month + 1, Payments: givers.length, 'Settled without a person': givers.length - cash.n - (keys.length - alone.size), 'Cash, one sentence each': cash.n, 'Needed an answer': keys.length - alone.size, 'Questions asked': tally.asked.size, Taps: tally.taps, 'Second record of a known donor': wrong.length - stranger.length, 'Booked to the wrong person': stranger.length, 'Still open': open });
}
console.table(Object.fromEntries(Object.keys(results[0]).slice(1).map((k) => [k, Object.fromEntries(results.map((r) => [`Month ${r.Month}`, r[k]]))])));
console.log(`Made-up data. Donors: ${people.length}. Without the app, UPAY's financial policy asks for four papers for each cash donation (daily log, deposit record, slip, receipt).`);
