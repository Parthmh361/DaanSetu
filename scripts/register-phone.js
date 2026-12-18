// One-time setup for a VPS: run on any computer on the same Wi-Fi as the SMS phone.
// Tells the phone to forward bank SMS (and a heartbeat) to PUBLIC_URL/api/sms-webhook.
process.env.DB_PATH = ':memory:';
const { registerSmsWebhook } = await import('../src/alerts.js');
try {
  if (!(await registerSmsWebhook())) throw new Error('Set SMS_GATEWAY_URL, SMS_GATEWAY_USER, SMS_GATEWAY_PASS and PUBLIC_URL in .env');
} catch (e) { console.error(e.message); process.exit(1); }
