// Verification tool for the exploded home page. Launches a throwaway headless
// Chrome, drives it over the DevTools protocol (no npm dependencies), scrolls
// the #explode section through four points, screenshots each, and checks that
// a click on "Open the live map" would still land on the link.
//
//   node scripts/explode-shots.mjs [--url http://localhost:4192/] [--out build/explode-shots] [--steps 0,0.35,0.7,1] [--expect-flat]
//
// Chrome is /Applications/Google Chrome.app/... unless $CHROME or $CHROME_PATH says otherwise.
// It never touches a real profile: each run uses a fresh temp user data dir.
import {spawn} from 'node:child_process';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const args = process.argv.slice(2);
const flag = name => args.includes('--' + name);
const option = (name, fallback) => { const i = args.indexOf('--' + name); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };
const url = option('url', 'http://localhost:4192/');
const outDir = resolve(option('out', 'build/explode-shots'));
const expectFlat = flag('expect-flat');
const steps = option('steps', '0,0.35,0.7,1').split(',').map(Number).filter(p => p >= 0 && p <= 1);
const chromePath = process.env.CHROME || process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
// Chrome will not start its sandbox as root, which is how cloud sessions run.
const rootArgs = process.getuid?.() === 0 ? ['--no-sandbox'] : [];
const sleep = ms => new Promise(done => setTimeout(done, ms));

let chrome = null, profile = null;
async function cleanup() {
  if (chrome && chrome.exitCode === null) {
    chrome.kill('SIGKILL');
    await new Promise(done => chrome.once('exit', done));
  }
  if (profile) await rm(profile, {recursive: true, force: true}).catch(() => {});
}

// Start Chrome and read the DevTools address it prints on stderr.
async function launch() {
  profile = await mkdtemp(join(tmpdir(), 'passage-explode-'));
  chrome = spawn(chromePath, ['--headless=new', '--enable-unsafe-swiftshader', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', ...rootArgs, 'about:blank'], {stdio: ['ignore', 'ignore', 'pipe']});
  return new Promise((done, fail) => {
    let text = '';
    const timer = setTimeout(() => fail(new Error('Chrome did not report a DevTools address in 15 s.')), 15000);
    chrome.once('error', fail);
    chrome.stderr.on('data', chunk => {
      text += chunk;
      const found = /DevTools listening on (ws:\/\/\S+)/.exec(text);
      if (found) { clearTimeout(timer); done(found[1]); }
    });
  });
}

// A tiny DevTools client: send(method, params) resolves with the result.
async function connect(browserWs) {
  const port = new URL(browserWs).port;
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = targets.find(t => t.type === 'page');
  if (!page) throw new Error('Chrome opened no page target.');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((done, fail) => { ws.onopen = done; ws.onerror = () => fail(new Error('DevTools connection failed.')); });
  let next = 1;
  const pending = new Map(), listeners = [];
  ws.onmessage = ({data}) => {
    const message = JSON.parse(data);
    if (message.id && pending.has(message.id)) {
      const {done, fail} = pending.get(message.id);
      pending.delete(message.id);
      message.error ? fail(new Error(message.error.message)) : done(message.result);
    } else if (message.method) listeners.forEach(listener => listener(message));
  };
  return {
    send: (method, params = {}) => new Promise((done, fail) => { const id = next++; pending.set(id, {done, fail}); ws.send(JSON.stringify({id, method, params})); }),
    on: listener => listeners.push(listener),
    close: () => ws.close(),
  };
}

const summary = {url, expectFlat, ready: false, state: null, errors: [], steps: [], hitTest: [], toggle: null, screenshots: []};

async function main() {
  await mkdir(outDir, {recursive: true});
  const cdp = await connect(await launch());
  // Console errors and uncaught exceptions fail the run.
  cdp.on(({method, params}) => {
    if (method === 'Runtime.exceptionThrown') summary.errors.push('exception: ' + (params.exceptionDetails.exception?.description || params.exceptionDetails.text));
    else if (method === 'Runtime.consoleAPICalled' && params.type === 'error') summary.errors.push('console: ' + params.args.map(a => a.value ?? a.description ?? '').join(' '));
    else if (method === 'Log.entryAdded' && params.entry.level === 'error') summary.errors.push('log: ' + params.entry.text + (params.entry.url ? ' ' + params.entry.url : ''));
  });
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {width: 1440, height: 900, deviceScaleFactor: 1, mobile: false});
  // Evaluate an expression in the page and return its JSON value.
  const run = async expression => {
    const {result, exceptionDetails} = await cdp.send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };
  const shot = async name => {
    const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'});
    const file = join(outDir, name + '.png');
    await writeFile(file, Buffer.from(data, 'base64'));
    summary.screenshots.push(file);
  };

  await cdp.send('Page.navigate', {url});
  // Wait up to 20 s for the section to finish its first frame.
  const deadline = Date.now() + 20000;
  let state = null;
  while (Date.now() < deadline) {
    state = await run(`document.querySelector('#explode')?.dataset.state || null`).catch(() => null);
    if (state === 'ready' || (expectFlat && Date.now() > deadline - 17000)) break;
    await sleep(250);
  }
  summary.state = state;
  summary.ready = state === 'ready';
  const present = await run(`Boolean(document.querySelector('#explode'))`);
  summary.sectionPresent = present;

  if (expectFlat) {
    await shot('flat');
    summary.flatOk = !present;
    if (present) summary.errors.push('expected the ordinary page, but #explode is present');
    return;
  }
  if (!summary.ready) {
    await shot('not-ready');
    summary.errors.push(present ? `#explode never reached data-state=ready (last state: ${state})` : '#explode is absent: this setup is unsupported, or ?flat is set');
    return;
  }

  // Scroll the section so progress p (0..1 of its scrollable height) is showing.
  const goTo = p => run(`(() => {
    const s = document.querySelector('#explode'), top = s.getBoundingClientRect().top + scrollY;
    scrollTo(0, top + (s.offsetHeight - innerHeight) * ${p});
    return {scrollY, e: s.dataset.e};
  })()`);
  // Does a click on the map link reach it? Ask where it is drawn.
  const hitTest = () => run(`(() => {
    const link = [...document.querySelectorAll('#explode a')].find(a => /open the live map/i.test(a.textContent));
    if (!link) return {found: false};
    const r = link.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    const inView = x >= 0 && y >= 0 && x < innerWidth && y < innerHeight;
    const hit = document.elementFromPoint(x, y);
    return {found: true, inView, x: Math.round(x), y: Math.round(y), hitsLink: Boolean(hit && (hit === link || link.contains(hit))), hit: hit ? hit.tagName.toLowerCase() + (hit.className ? '.' + String(hit.className).split(' ')[0] : '') : null};
  })()`);

  for (const p of steps) {
    await goTo(p);
    await sleep(1500);
    const e = await run(`document.querySelector('#explode').dataset.e`);
    summary.steps.push({progress: p, e});
    summary.hitTest.push({progress: p, ...await hitTest()});
    await shot(`p${String(Math.round(p * 100)).padStart(3, '0')}`);
  }

  // Click the toggle (at full explode it reads "Put it back together").
  const before = await run(`document.querySelector('#explode button')?.textContent.trim() || null`);
  const point = await run(`(() => { const b = document.querySelector('#explode button'); if (!b) return null; const r = b.getBoundingClientRect(); return {x: r.left + r.width / 2, y: r.top + r.height / 2}; })()`);
  if (point) {
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, x: point.x, y: point.y, button: 'left', clickCount: 1});
    await sleep(2500);   // the toggle plays the whole timeline in about 1.5 s
  }
  summary.toggle = {clicked: Boolean(point), labelBefore: before, labelAfter: await run(`document.querySelector('#explode button')?.textContent.trim() || null`), e: await run(`document.querySelector('#explode').dataset.e`)};
  await shot('toggle');
  cdp.close();
}

try {
  await main();
} catch (error) {
  summary.errors.push('tool: ' + error.message);
} finally {
  await cleanup();
}
console.log(JSON.stringify(summary, null, 2));
process.exitCode = summary.errors.length ? 1 : 0;
