// One donor, one history: consent, STOP, merges that can be undone, and corrections that keep the old entry.
import { all, get, run, tx, audit } from './db.js';
import { agreed } from './outbox.js';
import { clean, nextReceiptNo, normalPhone, normalEmail, rupees, toPaise, UserError } from './payments.js';
import { openPan } from './secure.js';
import { sameName } from './text.js';
import { allocate } from './ledger.js';

// A person staff know is new, even on a phone number the family shares.
export function addDonor({ name, phone, email, city }, by) {
  const n = clean(name), p = normalPhone(phone), e = normalEmail(email);
  if (!n || (phone && !p) || (email && !e)) throw new UserError(!n ? 'Please enter the name.' : phone && !p ? 'Please enter a valid phone number.' : 'Please enter a valid email address.');
  const id = Number(run('INSERT INTO donor(name, phone, email, city) VALUES (?,?,?,?)', n, p, e, clean(city)).lastInsertRowid);
  audit(by, 'donor.add', `donor:${id}`);
  return id;
}

export function setConsent(donorId, wants, proof) {
  for (const [purpose, yes] of Object.entries(wants)) {
    if (!yes) run("UPDATE consent SET withdrawn_at = datetime('now') WHERE donor_id = ? AND purpose = ? AND withdrawn_at IS NULL", donorId, purpose);
    else if (!agreed(donorId, purpose)) run('INSERT INTO consent(donor_id, purpose, proof) VALUES (?,?,?)', donorId, purpose, proof);
    // A "no" is kept too, so the chat does not ask again after every donation.
    if (!yes && !get('SELECT 1 FROM consent WHERE donor_id = ? AND purpose = ?', donorId, purpose)) run("INSERT INTO consent(donor_id, purpose, proof, withdrawn_at) VALUES (?,?,?, datetime('now'))", donorId, purpose, proof);
  }
}

const samePhone = (id) => all('SELECT id FROM donor WHERE id = ? OR phone = (SELECT phone FROM donor WHERE id = ?)', id, id).map((r) => r.id);
// Family members can share a phone, so STOP from it covers all of them.
export function stopOutreach(donorId, proof, by = 'donor') {
  for (const id of samePhone(donorId)) {
    run("UPDATE donor SET opted_out_at = coalesce(opted_out_at, datetime('now')) WHERE id = ?", id);
    setConsent(id, { updates: false, appeals: false }, proof);
    run("UPDATE message SET status = 'skipped', detail = 'Asked us to stop' WHERE donor_id = ? AND status IN ('queued','paused') AND category IN ('update','appeal','due')", id);
    run("UPDATE due SET status = 'stopped' WHERE donor_id = ? AND status = 'open'", id);
    run("UPDATE subscription SET status = 'cancelled' WHERE donor_id = ? AND status = 'active'", id);
  }
  audit(by, 'donor.stop', `donor:${donorId}`, { proof });
}
export function resumeOutreach(donorId, proof, by = 'donor') {
  for (const id of samePhone(donorId)) run('UPDATE donor SET opted_out_at = NULL WHERE id = ?', id);
  audit(by, 'donor.start', `donor:${donorId}`, { proof });
}

const CONTACT = ['name', 'phone', 'email', 'city', 'pan_enc', 'birthday', 'jid', 'wa_user_id', 'last_inbound_at'];
// The merged record stays and only points at the other one. What the other one gains is written in the log, so the merge can be undone.
export function mergeDonors(fromId, toId, by) {
  return tx(() => {
    const [from, to] = [fromId, toId].map((id) => get('SELECT * FROM donor WHERE id = ? AND merged_into IS NULL', Number(id)));
    if (!from || !to || from.id === to.id) throw new UserError('Choose two different donor records.');
    const moved = [{ id: from.id, was: null }, ...all('SELECT id FROM donor WHERE merged_into = ?', from.id).map((r) => ({ id: r.id, was: from.id }))];
    for (const m of moved) run('UPDATE donor SET merged_into = ? WHERE id = ?', to.id, m.id);
    const filled = CONTACT.filter((c) => to[c] === null && from[c] !== null);
    for (const c of filled) run(`UPDATE donor SET ${c} = ? WHERE id = ?`, from[c], to.id);
    const stopped = !!from.opted_out_at && !to.opted_out_at;
    if (stopped) run('UPDATE donor SET opted_out_at = ? WHERE id = ?', from.opted_out_at, to.id);
    // The person's answer about news and requests comes along. Where the two records disagree, "no" counts.
    const copied = [], ended = [];
    for (const purpose of ['updates', 'appeals']) {
      const [a, b] = [from.id, to.id].map((d) => get('SELECT * FROM consent WHERE donor_id = ? AND purpose = ? ORDER BY withdrawn_at IS NOT NULL, id DESC LIMIT 1', d, purpose));
      if (a && !b) copied.push(Number(run('INSERT INTO consent(donor_id, purpose, given_at, withdrawn_at, proof) VALUES (?,?,?,?,?)', to.id, purpose, a.given_at, a.withdrawn_at, `From merged record ${from.id}: ${a.proof}`).lastInsertRowid));
      else if (a?.withdrawn_at && !b.withdrawn_at) { run('UPDATE consent SET withdrawn_at = ? WHERE id = ?', a.withdrawn_at, b.id); ended.push(b.id); }
    }
    const id = Number(run('INSERT INTO merge_log(from_id, to_id, moved, by) VALUES (?,?,?,?)', from.id, to.id, JSON.stringify({ moved, filled, stopped, copied, ended }), by).lastInsertRowid);
    audit(by, 'donor.merge', `donor:${to.id}`, { from: from.id, merge: id });
    return id;
  });
}
// shortcut: donations that arrived after the merge stay with the surviving record, move them by hand if a merge is ever undone late
export function undoMerge(mergeId, by) {
  tx(() => {
    const l = get('SELECT * FROM merge_log WHERE id = ? AND undone_at IS NULL', Number(mergeId));
    if (!l) throw new UserError('This merge was already undone.');
    const { moved, filled, stopped, copied, ended } = JSON.parse(l.moved), ids = new Set(moved.map((m) => m.id));
    if (all('SELECT moved FROM merge_log WHERE id > ? AND undone_at IS NULL', l.id).some((x) => JSON.parse(x.moved).moved.some((m) => ids.has(m.id)))) throw new UserError('Undo the later merge of this donor first.');
    for (const m of moved) run('UPDATE donor SET merged_into = ? WHERE id = ?', m.was, m.id);
    for (const c of filled) run(`UPDATE donor SET ${c} = NULL WHERE id = ? AND ${c} = (SELECT ${c} FROM donor WHERE id = ?)`, l.to_id, l.from_id);
    if (stopped) run('UPDATE donor SET opted_out_at = NULL WHERE id = ?', l.to_id);
    for (const c of copied) run('DELETE FROM consent WHERE id = ?', c);
    for (const c of ended) run('UPDATE consent SET withdrawn_at = NULL WHERE id = ?', c);
    run("UPDATE merge_log SET undone_at = datetime('now') WHERE id = ?", l.id);
    audit(by, 'donor.merge.undo', `donor:${l.to_id}`, { from: l.from_id, merge: l.id });
  });
}

// Money entries are never edited. The wrong one becomes void and a new one, with a new receipt number, points back to it.
export function correctDonation(id, { amount, donorId, reason, cancel }, by) {
  return tx(() => {
    const g = get("SELECT * FROM donation WHERE id = ? AND status IN ('received','pending')", Number(id));
    if (!g) throw new UserError('Only a received or waiting donation can be corrected.');
    if (!clean(reason)) throw new UserError('Please give a reason.');
    const paise = amount ? toPaise(amount) : g.amount_paise, to = donorId ? get('SELECT coalesce(merged_into, id) AS id FROM donor WHERE id = ?', Number(donorId))?.id : g.donor_id;
    if (!paise || !to) throw new UserError(paise ? 'That donor was not found.' : 'Please enter a valid amount.');
    if (g.refunded_paise > paise) throw new UserError('More than this amount was already refunded.');
    run("UPDATE donation SET status = 'void', gateway_id = NULL, view_token = CASE WHEN ? THEN NULL ELSE view_token END, note = ? WHERE id = ?", to === g.donor_id && !cancel ? 1 : 0, `${cancel ? 'Cancelled' : 'Corrected'}: ${clean(reason, 200)}${g.gateway_id ? ` (reference ${g.gateway_id})` : ''}`, g.id);
    let fresh = null;
    if (!cancel) {
      const receipt = g.receipt_no && nextReceiptNo();
      fresh = Number(run(`INSERT INTO donation(donor_id, amount_paise, refunded_paise, method, channel, cause, centre_id, campaign_id, dedication, status, gateway_id, received_at, payer_name, deposited_by, receipt_no,
          intent_id, confirmed_by, corrects, note) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        to, paise, g.refunded_paise, g.method, g.channel, g.cause, g.centre_id, g.campaign_id, g.dedication, g.status, g.gateway_id, g.received_at, g.payer_name, g.deposited_by, receipt,
        g.intent_id, by, g.id, `Corrects donation ${g.id}: ${clean(reason, 200)}`).lastInsertRowid);
      if (receipt && g.intent_id) run('UPDATE intent SET receipt_no = ? WHERE id = ?', receipt, g.intent_id);
      if (to === g.donor_id) { // the donor's own link and what we told them move to the corrected entry
        run('UPDATE donation SET view_token = ? WHERE id = ?', g.view_token, fresh);
        run('UPDATE message SET donation_id = ? WHERE donation_id = ?', fresh, g.id);
      }
    }
    allocate();
    audit(by, cancel ? 'donation.void' : 'donation.correct', `donation:${g.id}`, { before: { amount: g.amount_paise, donor: g.donor_id }, after: cancel ? null : { amount: paise, donor: to, donation: fresh }, reason });
    return fresh;
  });
}

// Cash the office counted itself, or whose deposit slip it holds: received before the bank line comes.
export function receiveCash(ids, reason, by) {
  if (!clean(reason)) throw new UserError('Please say how you checked this money.');
  return tx(() => ids.map((id) => {
    if (!run("UPDATE donation SET status = 'received', receipt_no = ?, confirmed_by = ?, note = ? WHERE id = ? AND status = 'pending'", nextReceiptNo(), by, `Checked by staff: ${clean(reason, 200)}`, Number(id)).changes) throw new UserError('This donation is not waiting any more.');
    audit(by, 'donation.receive', `donation:${id}`, { reason });
    return Number(id);
  }));
}

// One line per donor, PAN and way of paying for the financial year that starts in this April. Accounts fills the yearly donation statement (Form 113) from it.
export function yearList(year) {
  const lines = new Map();
  for (const g of all(`SELECT r.id, CASE WHEN i.donor_pan IS NULL THEN r.name ELSE coalesce(i.donor_name, r.name) END AS name, coalesce(i.donor_pan, r.pan_enc, d.pan_enc) AS sealed, r.address, r.city, g.method, g.channel, g.payer_name, g.amount_paise - g.refunded_paise AS paise
      FROM donation g JOIN donor d ON d.id = g.donor_id JOIN donor r ON r.id = coalesce(d.merged_into, d.id) LEFT JOIN intent i ON i.id = g.intent_id
      WHERE g.status = 'received' AND g.amount_paise > g.refunded_paise AND date(g.received_at, '+330 minutes') BETWEEN ? AND ? ORDER BY r.id, g.received_at`, `${year}-04-01`, `${year + 1}-03-31`)) {
    const pan = openPan(g.sealed), paid = { cash: 'Cash', other: 'Other' }[g.method] ?? 'Electronic or cheque', key = [g.id, pan, paid].join('|');
    const line = lines.get(key) ?? lines.set(key, { ...g, pan, paid, donations: 0, total: 0, check: new Set() }).get(key);
    line.donations++;
    line.total += g.paise;
    if (!g.name) line.check.add('Name missing');
    if (!pan) line.check.add('PAN missing');
    if (!g.address) line.check.add('Address missing');
    if (paid === 'Cash' && g.paise > 200000) line.check.add('A cash donation above 2,000 rupees gives no tax deduction');
    if (g.payer_name && g.name && !g.payer_name.includes('@') && !sameName(g.payer_name, g.name)) line.check.add(`Paid by ${g.payer_name}`);
    if (g.channel === 'platform') line.check.add('Given through another website: check who issues the certificate');
  }
  return [...lines.values()].map((l) => [l.id, l.name, l.pan, l.address, l.city, l.paid, l.donations, rupees(l.total), [...l.check].join('. ')]);
}
