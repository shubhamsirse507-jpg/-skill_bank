import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE || 'http://localhost:5173';
const OUT = process.env.OUT || '.';
const SHOTS = path.join(OUT, 'screenshots');
fs.mkdirSync(SHOTS, { recursive: true });
const CODE = /[a-z0-9]{3}-[a-z0-9]{4}-[a-z0-9]{3}/;
const stamp = Date.now();
const results = [];
const browserErrors = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rec = (name, ok, note = '') => {
  results.push({ name, ok, note });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${note ? '  - ' + note : ''}`);
};

async function launch() {
  const args = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'];
  for (const channel of ['chrome', 'msedge']) {
    try { return await chromium.launch({ channel, headless: true, args }); } catch (e) { /* try next */ }
  }
  throw new Error('Could not start Chrome or Edge. Install Google Chrome and retry.');
}

const byName = (page, re) => page.getByRole('button', { name: re }).first();
async function has(page, re, timeout = 2500) {
  try { await byName(page, re).waitFor({ state: 'visible', timeout }); return true; } catch { return false; }
}
async function tryClick(page, re, timeout = 3000) {
  try { const l = byName(page, re); await l.waitFor({ state: 'visible', timeout }); await l.click({ timeout }); return true; } catch { return false; }
}
async function listButtons(page) {
  return page.evaluate(() => [...document.querySelectorAll('button,[role=button]')]
    .map((b) => (b.getAttribute('aria-label') || b.title || b.innerText || '').trim().replace(/\s+/g, ' ')).filter(Boolean));
}
async function mediaState(page) {
  return page.evaluate(() => {
    const vids = [...document.querySelectorAll('video')];
    const auds = [...document.querySelectorAll('audio')];
    const tracks = vids.concat(auds).flatMap((m) => (m.srcObject ? m.srcObject.getTracks().map((t) => ({ kind: t.kind, enabled: t.enabled, state: t.readyState })) : []));
    return { videos: vids.length, playing: vids.filter((v) => v.readyState >= 2 && v.videoWidth > 0).length, tracks };
  });
}
async function signature(page, re) {
  try { return await byName(page, re).evaluate((e) => [e.getAttribute('aria-label') || e.title || e.innerText, e.getAttribute('aria-pressed'), e.className].join('|')); } catch { return 'missing'; }
}

async function signup(page, label) {
  const email = `e2e_${label}_${stamp}@example.com`;
  const password = 'E2eTest#12345';
  const name = `E2E ${label}`;
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await sleep(1500);
  try { await page.getByText(/sign ?up|create (an )?account|register/i).first().click({ timeout: 2000 }); } catch { /* maybe already signup form */ }
  await sleep(500);
  const inputs = page.locator('input:visible');
  const n = await inputs.count();
  for (let i = 0; i < n; i++) {
    const el = inputs.nth(i);
    const type = (await el.getAttribute('type')) || 'text';
    if (type === 'email') await el.fill(email);
    else if (type === 'password') await el.fill(password);
    else if (type === 'text') await el.fill(name);
  }
  try { await page.locator('form button[type=submit], form button:not([type])').first().click({ timeout: 3000 }); }
  catch { await tryClick(page, /sign ?up|create account|register|continue|submit/i); }
  return has(page, /sign ?out|log ?out/i, 15000);
}

async function enterRoom(page) {
  for (let i = 0; i < 5; i++) {
    const inCall = (await page.locator('video').count()) > 0 && (await has(page, /leave/i, 1200));
    if (inCall) return true;
    await tryClick(page, /^(join( now| meeting| room)?|start( meeting)?|enter( room)?)$|join now|join meeting|start meeting/i, 2500);
    await sleep(1500);
  }
  return (await page.locator('video').count()) > 0;
}

async function findRoomCode(page) {
  const m = page.url().match(CODE);
  if (m) return m[0];
  const t = await page.evaluate(() => document.body.innerText + ' ' + [...document.querySelectorAll('input,textarea')].map((i) => i.value).join(' '));
  const m2 = t.match(CODE);
  return m2 ? m2[0] : null;
}

const browser = await launch();
const ctxOpts = { permissions: ['camera', 'microphone'], viewport: { width: 1280, height: 800 } };
const ctxA = await browser.newContext(ctxOpts);
const ctxB = await browser.newContext(ctxOpts);
const A = await ctxA.newPage();
const B = await ctxB.newPage();
for (const [n, p] of [['A', A], ['B', B]]) {
  p.on('pageerror', (e) => browserErrors.push(`[${n}] ${e.message}`));
  p.on('console', (m) => { if (m.type() === 'error') browserErrors.push(`[${n}] ${m.text()}`); });
}

try {
  rec('User A signs up and logs in', await signup(A, 'A'));
  rec('User B signs up and logs in', await signup(B, 'B'));

  const clicked = await tryClick(A, /create meeting room|start meeting|new meeting|create room/i, 5000);
  rec('Start / Create Meeting button', clicked);
  await sleep(2500);
  const code = await findRoomCode(A);
  rec('Room code / link is created', !!code, code || 'no room code found on page');
  rec('Host enters the room (video appears)', await enterRoom(A));
  await sleep(2000);
  await A.screenshot({ path: path.join(SHOTS, 'A-room.png') });

  if (code) {
    await B.goto(`${BASE}/room/${code}`, { waitUntil: 'domcontentloaded' });
    await sleep(2000);
    rec('Second user joins with the room link', await enterRoom(B));
  } else {
    rec('Second user joins with the room link', false, 'skipped, no room code');
  }
  await sleep(6000);

  const sa = await mediaState(A);
  const sb = await mediaState(B);
  rec('Camera: local video is playing (A)', sa.playing >= 1, `playing=${sa.playing}/${sa.videos}`);
  rec('Video: A sees the other participant', sa.playing >= 2, `playing=${sa.playing}`);
  rec('Video: B sees the other participant', sb.playing >= 2, `playing=${sb.playing}`);
  rec('Audio: live audio tracks present (A)', sa.tracks.some((t) => t.kind === 'audio' && t.state === 'live'));
  rec('Audio: live audio tracks present (B)', sb.tracks.some((t) => t.kind === 'audio' && t.state === 'live'));

  const micRe = /mic|mute/i;
  const camRe = /camera|video/i;
  let before = await signature(A, micRe); let tb = JSON.stringify((await mediaState(A)).tracks);
  const micClicked = await tryClick(A, micRe); await sleep(800);
  let after = await signature(A, micRe); let ta = JSON.stringify((await mediaState(A)).tracks);
  rec('Mic button toggles', micClicked && (before !== after || tb !== ta));

  before = await signature(A, camRe); tb = JSON.stringify((await mediaState(A)).tracks);
  const camClicked = await tryClick(A, camRe); await sleep(800);
  after = await signature(A, camRe); ta = JSON.stringify((await mediaState(A)).tracks);
  rec('Camera button toggles', camClicked && (before !== after || tb !== ta));

  rec('Screen share button present', await has(A, /share|screen|present/i));
  rec('Raise hand button works', await tryClick(A, /raise|hand/i));
  const reactOpen = await tryClick(A, /react|emoji/i);
  if (reactOpen) { try { await A.getByText('\u{1F44D}').first().click({ timeout: 2000 }); } catch { /* picker may differ */ } }
  rec('Reactions button works', reactOpen);

  const msg = `hello-${stamp}`;
  let chatOk = false;
  if (await tryClick(A, /chat|message/i)) {
    try {
      const box = A.getByPlaceholder(/message|type/i).first();
      await box.fill(msg, { timeout: 3000 });
      await box.press('Enter');
      await tryClick(B, /chat|message/i);
      await B.getByText(msg).first().waitFor({ state: 'visible', timeout: 6000 });
      chatOk = true;
    } catch { chatOk = false; }
  }
  rec('Chat: message from A reaches B', chatOk);

  let partOk = false;
  if (await tryClick(A, /participant|people/i)) {
    try { await A.getByText('E2E B').first().waitFor({ state: 'visible', timeout: 5000 }); partOk = true; } catch { partOk = false; }
  }
  rec('Participants panel lists the other user', partOk);

  rec('Host: End Meeting for All button present', await has(A, /end( meeting)?( for all)?/i));
  rec('Host: Lock room button present', await has(A, /lock/i));
  rec('Host: Mute all button present', await has(A, /mute all/i));

  const allButtons = await listButtons(A);
  console.log('\nButtons found in the room (for debugging):\n  ' + [...new Set(allButtons)].join(' | '));
  await A.screenshot({ path: path.join(SHOTS, 'A-final.png') });
  await B.screenshot({ path: path.join(SHOTS, 'B-final.png') });

  const left = await tryClick(B, /leave/i);
  await tryClick(B, /^(leave|confirm|yes)/i, 1500);
  await sleep(3000);
  rec('Leave button works (B leaves)', left && (await B.locator('video').count()) === 0);
} catch (e) {
  rec('Test run finished without crashing', false, e.message);
}

await browser.close();
const uniqueErrors = [...new Set(browserErrors)].slice(0, 10);
console.log('\nBrowser console errors (first 10):' + (uniqueErrors.length ? '\n  ' + uniqueErrors.join('\n  ') : ' none'));
const failed = results.filter((r) => !r.ok);
console.log(`\nRESULT: ${results.length - failed.length} passed, ${failed.length} failed`);
fs.writeFileSync(path.join(OUT, 'e2e-results.json'), JSON.stringify({ results, uniqueErrors }, null, 2));
process.exit(failed.length ? 1 : 0);
