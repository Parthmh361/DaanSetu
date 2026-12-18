import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

process.env.DB_PATH = ':memory:';
process.env.UPI_VPA = 'ngo@cbin';
const { parseBankAlert, looksLikeCredit, verifySmsSignature, isBankSender } = await import('../src/alerts.js');

const withEnv = (vars, fn) => {
  const old = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try { fn(); } finally { for (const [k, v] of Object.entries(old)) v === undefined ? delete process.env[k] : (process.env[k] = v); }
};

// Representative credit SMS wordings from Indian banks for account ...5450, amount ₹1,500.37, UTR 412345678901.
const CREDITS = {
  'Central Bank': 'Your A/c XXXXXX5450 is credited by Rs.1500.37 on 14-12-2026 by UPI Ref No 412345678901 -Central Bank of India',
  'Central Bank 2': 'Dear Customer, Rs.1,500.37 credited to your A/c No. XX5450 on 14/12/2026 thru UPI Ref 412345678901. Avl Bal Rs.2,001.37 -CBoI',
  SBI: 'Dear SBI UPI User, ur A/cX5450 credited by Rs1500.37 on 14Dec26 by  (Ref no 412345678901)',
  'SBI no currency': 'Dear UPI user A/C X5450 credited by 1500.37 on date 14Dec26 by ASHA (Ref no 412345678901) -SBI',
  HDFC: 'Money Received - INR 1,500.37 in your HDFC Bank A/c xx5450 by VPA asha@okaxis on 14-12-26. UPI Ref No: 412345678901',
  ICICI: 'Dear Customer, Acct XX450 is credited with Rs 1500.37 on 14-Dec-26 from ASHA. UPI:412345678901-ICICI Bank.',
  Axis: 'INR 1500.37 credited to A/c no. XX5450 on 14-12-26 at 10:00:00 IST. Info- UPI/P2A/412345678901/ASHA - Axis Bank',
  BoB: 'Rs.1500.37 Credited to A/c ...5450 thru UPI/412345678901 by asha@okaxis. Total Bal:Rs.10500.00CR. Avlbl Amt:Rs.10500.00 - Bank of Baroda',
  PNB: 'A/c XX5450 credited INR 1,500.37 dt 14-12-26 thru UPI:412345678901. Bal INR 10,500.00 Not you? Fwd this SMS to 9264092640 -PNB',
  Kotak: 'Received Rs.1500.37 in your Kotak Bank a/c XX5450 from asha@okaxis on 14-12-26.UPI Ref:412345678901.',
  Union: 'A/c *5450 Credited for Rs:1500.37 on 14-12-2026 10:00:00 by Mob Bk ref no 412345678901 Avl Bal Rs:10500.00 -Union Bank',
  'Central Bank ending': 'A/c ending 5450 credited with INR 1,500.37 on 14-12-26 UPI/412345678901 -Central Bank',
};

test('credit SMS from many banks parse to amount + UTR, never the balance', () => {
  withEnv({ BANK_ACCOUNT_LAST4: '5450' }, () => {
    for (const [bank, sms] of Object.entries(CREDITS)) {
      const r = parseBankAlert(sms);
      assert.deepEqual([r?.amount_paise, r?.utr], [150037, '412345678901'], bank);
    }
  });
});

test('debits, OTPs, collect requests, promos and other accounts are ignored', () => {
  withEnv({ BANK_ACCOUNT_LAST4: '5450' }, () => {
    for (const sms of [
      'Dear UPI user A/C X5450 debited by 20.0 on date 14Dec26 trf to RAVI Refno 412345678901. If not u? call 1800111109. -SBI',
      'ICICI Bank Acct XX450 debited for Rs 500.00 on 14-Dec-26; ASHA credited. UPI:412345678901.',
      'Sent Rs.500.00 From HDFC Bank A/C *5450 To ASHA On 14/12/26 Ref 412345678901',
      'OTP for crediting Rs 500 to A/c XX5450 is 123456. Do not share. -SBI',
      'RAVI has requested money of Rs 500.00 on your A/c XX5450. UPI Ref 412345678901',
      'Rs.500 will be credited to your A/c XX5450 shortly',
      'Get credited with offers on our Card!',
      'Your A/c XXXXXX9999 is credited by Rs.1.37 on 14-12-2026 by UPI Ref No 412345678901',
    ]) assert.equal(parseBankAlert(sms), null, sms);
  });
});

test('unparseable credit-looking SMS are flagged, OTPs never are', () => {
  assert.equal(looksLikeCredit('Your account has been credited. Thank you.'), true);
  assert.equal(looksLikeCredit('OTP 123456 for credited amount'), false);
  assert.equal(looksLikeCredit('Your A/c XX5450 is debited by Rs 5'), false);
});

test('SMS webhook signature: valid passes, tampered or stale fails', () => {
  const key = 'k3y', body = '{"event":"sms:received"}', ts = String(Math.floor(Date.now() / 1000));
  const sig = createHmac('sha256', key).update(body + ts).digest('hex');
  assert.equal(verifySmsSignature(body, sig, ts, key), true);
  assert.equal(verifySmsSignature(body + ' ', sig, ts, key), false);
  assert.equal(verifySmsSignature(body, sig, ts, 'other'), false);
  assert.equal(verifySmsSignature(body, sig, ts, key, Date.now() + 10 * 60 * 1000), false);
  assert.equal(verifySmsSignature(body, undefined, ts, key), false);
  assert.equal(verifySmsSignature(body, sig, ts, undefined), false);
});

test('only the configured bank sender IDs are trusted', () => {
  withEnv({ BANK_SMS_SENDERS: 'CENTBK,CBOI' }, () => {
    assert.equal(isBankSender('JD-CENTBK-S'), true);
    assert.equal(isBankSender('VM-CBoI'), true);
    assert.equal(isBankSender('VM-SBIUPI'), false);
    assert.equal(isBankSender('+919800000000'), false);
    assert.equal(isBankSender(null), false);
  });
  withEnv({ BANK_SMS_SENDERS: '' }, () => assert.equal(isBankSender('JD-CENTBK-S'), false));
});
