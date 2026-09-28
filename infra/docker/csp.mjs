// Fills the {{CLERK_*}} slots in nginx.conf's Content-Security-Policy.
//   node csp.mjs nginx.conf > out.conf     (reads VITE_CLERK_PUBLISHABLE_KEY)
// Without a Clerk key the slots are emptied and the policy stays strict.
// With one, only that Clerk instance's Frontend API host is allowed, plus the
// hosts Clerk's UI needs (bot protection, avatars) and inline styles.
import { readFileSync } from 'node:fs';

const key = process.env.VITE_CLERK_PUBLISHABLE_KEY ?? '';
let slots = { SCRIPT: '', STYLE: '', IMG: '', CONNECT: '', FRAME: " 'none'" };

if (key) {
  const match = /^pk_(test|live)_([A-Za-z0-9+/=_-]+)$/.exec(key);
  if (!match) throw new Error('VITE_CLERK_PUBLISHABLE_KEY is not a Clerk publishable key');
  const host = Buffer.from(match[2], 'base64').toString('utf8').replace(/\$$/, '');
  if (!/^[a-z0-9.-]+$/i.test(host)) throw new Error(`Unexpected Clerk Frontend API host: ${host}`);
  const fapi = `https://${host}`;
  const protect = 'https://*.protect.clerk.com';
  const turnstile = 'https://challenges.cloudflare.com';
  slots = {
    SCRIPT: ` ${fapi} ${turnstile} ${protect}`,
    STYLE: " 'unsafe-inline'",
    IMG: ' https://img.clerk.com',
    CONNECT: ` ${fapi} ${protect}`,
    FRAME: ` 'self' ${turnstile} ${protect}`,
  };
}

let conf = readFileSync(process.argv[2], 'utf8');
for (const [name, value] of Object.entries(slots)) conf = conf.replaceAll(`{{CLERK_${name}}}`, value);
if (/\{\{CLERK_[A-Z]+\}\}/.test(conf)) throw new Error('Unfilled {{CLERK_*}} slot in nginx.conf');
process.stdout.write(conf);
