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

let server;
const onData = (buf) => {
  const url = String(buf).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/)?.[0];
  if (!url || server) return;
  console.log(`\nPublic URL (changes every run, print the poster after starting): ${url}\n`);
  server = spawn(process.execPath, ['--no-warnings=ExperimentalWarning', '--env-file-if-exists=.env', 'src/server.js'],
    { stdio: 'inherit', env: { ...process.env, PUBLIC_URL: url } });
  server.on('exit', (code) => { cf.kill(); process.exit(code ?? 0); });
};
cf.stdout.on('data', onData);
cf.stderr.on('data', onData);

const stop = () => { server?.kill(); cf.kill(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
