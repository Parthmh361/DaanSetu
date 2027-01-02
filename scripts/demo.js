// Laptop demo: opens a free Cloudflare quick tunnel (HTTPS, no account) and starts the server with that URL.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

const PORT = process.env.PORT || 3000;
const candidates = ['bin/cloudflared.exe', 'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe', 'C:\\Program Files\\cloudflared\\cloudflared.exe'];
const bin = process.env.CLOUDFLARED || candidates.find((p) => existsSync(p)) || 'cloudflared';

const cf = spawn(bin, ['tunnel', '--no-autoupdate', '--url', `http://localhost:${PORT}`], { stdio: ['ignore', 'pipe', 'pipe'] });
cf.on('error', () => {
  console.error("cloudflared not found. Download cloudflared-windows-amd64.exe from https://github.com/cloudflare/cloudflared/releases/latest and save it as bin/cloudflared.exe");
  process.exit(1);
});

// The address is new on every start, so Meta is told where to send what people write. Meta calls the address at once to check it.
async function tellMeta(url) {
  const { WHATSAPP_APP_ID: id, WHATSAPP_APP_SECRET: secret, WHATSAPP_VERIFY_TOKEN: verify, WHATSAPP } = process.env;
  if (WHATSAPP === 'off' || !id || !secret || !verify) return;
  const body = new URLSearchParams({ object: 'whatsapp_business_account', callback_url: `${url}/api/whatsapp/webhook`, verify_token: verify, fields: 'messages' });
  for (let tries = 1; ; tries++) { // a new tunnel needs a while. This computer does not look the address up itself: asked too early, it remembers "not found" for minutes
    await new Promise((r) => setTimeout(r, 8000));
    const r = await fetch(`https://graph.facebook.com/v27.0/${id}/subscriptions`, { method: 'POST', headers: { authorization: `Bearer ${id}|${secret}` }, body });
    if (r.ok) break;
    if (tries === 15) throw new Error((await r.json().catch(() => ({}))).error?.message ?? `it answered ${r.status}`);
  }
  console.log('Meta sends the WhatsApp messages to this address now.');
}

let server;
const onData = (buf) => {
  const url = String(buf).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/)?.[0];
  if (!url || server) return;
  console.log(`\nPublic URL (changes every run, print the poster after starting): ${url}\n`);
  server = spawn(process.execPath, ['--no-warnings=ExperimentalWarning', '--env-file-if-exists=.env', 'src/server.js'],
    { stdio: 'inherit', env: { ...process.env, PUBLIC_URL: url } });
  server.on('exit', (code) => { cf.kill(); process.exit(code ?? 0); });
  tellMeta(url).catch((e) => console.error('Meta does not know the new address, so replies on WhatsApp do not arrive:', e.message));
};
cf.stdout.on('data', onData);
cf.stderr.on('data', onData);

const stop = () => { server?.kill(); cf.kill(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
