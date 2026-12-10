import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {canvasFeatures, explodeSupport} from '../dist/site/explode/support.mjs';

const dir = fileURLToPath(new URL('../dist/site/explode/', import.meta.url));

// A fake window. `over` switches single features off or changes the screen.
function fakeWindow(over = {}) {
  const o = {generation: 'current', webgl2: true, search: '', reduced: false, fine: true, width: 1440, height: 900, ...over};
  const canvasProto = o.generation === 'current' ? {requestPaint() {}} : {layoutSubtree: false};
  const glProto = o.generation === 'current' ? {texElementSubImage2D() {}} : {texElementImage2D() {}};
  return {
    HTMLCanvasElement: {prototype: canvasProto},
    WebGL2RenderingContext: o.webgl2 ? {prototype: glProto} : undefined,
    document: {createElement: () => ({setAttribute(name, value) { if (name === 'content' && o.generation === 'current') this.content = value; }})},
    location: {search: o.search},
    matchMedia: query => ({matches:
      query.includes('prefers-reduced-motion') ? o.reduced
      : query.includes('pointer: fine') ? o.fine
      : query.includes('min-width') ? o.width >= 1024
      : query.includes('min-height') ? o.height >= 640 : false}),
  };
}

test('explodeSupport reports the current generation on a capable computer', () => {
  assert.equal(explodeSupport(fakeWindow()).generation, 'current');
});

test('explodeSupport reports an earlier generation when only the old upload function exists', () => {
  const features = explodeSupport(fakeWindow({generation: 'earlier'}));
  assert.equal(features.generation, 'earlier');
  assert.equal(features.geometry, false);
});

test('explodeSupport is null without WebGL2', () => {
  assert.equal(explodeSupport(fakeWindow({webgl2: false})), null);
  assert.equal(canvasFeatures(fakeWindow({webgl2: false})), null);
});

test('explodeSupport is null for ?flat, reduced motion, a coarse pointer and a narrow screen', () => {
  assert.equal(explodeSupport(fakeWindow({search: '?flat'})), null);
  assert.equal(explodeSupport(fakeWindow({search: '?a=1&flat'})), null);
  assert.equal(explodeSupport(fakeWindow({reduced: true})), null);
  assert.equal(explodeSupport(fakeWindow({fine: false})), null);
  assert.equal(explodeSupport(fakeWindow({width: 600})), null);
  assert.equal(explodeSupport(fakeWindow({height: 500})), null);
  // canvasFeatures alone ignores the screen.
  assert.ok(canvasFeatures(fakeWindow({width: 600})));
});

test('explodeSupport is null in Node and for a window that throws', () => {
  assert.equal(explodeSupport({}), null);
  assert.equal(explodeSupport({get location() { throw Error('no'); }}), null);
});

// Math helpers land from another file; skip with a reason if they are missing.
const mathFile = join(dir, 'math.mjs');
const math = existsSync(mathFile) ? await import(mathFile) : null;
const needMath = (name, body) => test(name, t => {
  if (!math) return t.skip('dist/site/explode/math.mjs does not exist yet');
  return body(math, t);
});

needMath('explodeFromScroll is 0 at the top, 1 at the end, monotonic and clamped', ({explodeFromScroll}) => {
  assert.equal(explodeFromScroll(0), 0);
  assert.equal(explodeFromScroll(1), 1);
  assert.equal(explodeFromScroll(-0.5), 0);
  assert.equal(explodeFromScroll(1.5), 1);
  let last = -Infinity;
  for (let i = 0; i <= 200; i++) {
    const value = explodeFromScroll(i / 200);
    assert.ok(value >= last, `not monotonic at ${i / 200}`);
    assert.ok(value >= 0 && value <= 1);
    last = value;
  }
});

needMath('fitScale fits a 1280 by 760 sheet inside a 1440 by 900 stage', ({fitScale, SHEET}) => {
  assert.deepEqual({W: SHEET.W, H: SHEET.H}, {W: 1280, H: 760});
  const scale = fitScale({width: 1440, height: 900}, SHEET);
  assert.ok(scale > 0 && scale * 1280 <= 1440 && scale * 760 <= 900, 'sheet overflows the stage: ' + scale);
});

needMath('the head on camera at e = 0 projects the sheet centre to clip (0, 0) and the corners symmetrically', ({camera, transform, project, SHEET}) => {
  const {vp, scale} = camera({e: 0, width: 1440, height: 900});
  const clip = (x, y) => { const c = transform(vp, [x, y, 0]); return [c[0] / c[3], c[1] / c[3]]; };
  const c = clip(SHEET.W / 2, SHEET.H / 2);
  assert.ok(Math.abs(c[0]) < 1e-4 && Math.abs(c[1]) < 1e-4, 'centre is not at clip origin: ' + c);
  const tl = clip(0, 0), br = clip(SHEET.W, SHEET.H), tr = clip(SHEET.W, 0), bl = clip(0, SHEET.H);
  assert.ok(Math.abs(tl[0] + br[0]) < 1e-4 && Math.abs(tl[1] + br[1]) < 1e-4);
  assert.ok(Math.abs(tr[0] + bl[0]) < 1e-4 && Math.abs(tr[1] + bl[1]) < 1e-4);
  // Head on, the page is not mirrored or flipped (x right, y down) and is drawn at fitScale.
  assert.ok(tl[0] < 0 && tl[1] > 0);
  const [x0, y0] = project(vp, [0, 0, 0], 1440, 900), [x1, y1] = project(vp, [SHEET.W, SHEET.H, 0], 1440, 900);
  assert.ok(Math.abs((x1 - x0) - SHEET.W * scale) < 0.01 && Math.abs((y1 - y0) - SHEET.H * scale) < 0.01);
});

// Copy check: every string a reader sees must follow the house rules.
test('visible strings in the explode modules have no hyphens, dashes or exclamation marks', () => {
  const files = readdirSync(dir).filter(name => name.endsWith('.mjs'));
  assert.ok(files.length > 0);
  // Quoted strings that read as words (a space or a capital letter, not code or CSS).
  const strings = source => [...source.matchAll(/(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g)].map(match => match[2]);
  const label = /^[A-Z][A-Za-z ,.'?]+$|aria-label|^(Put|Take|Drag|Scroll)\b/;
  for (const file of files) {
    const source = readFileSync(join(dir, file), 'utf8');
    for (const text of strings(source).filter(s => label.test(s) && /\s/.test(s) && s.length < 120)) {
      assert.doesNotMatch(text, /[-‐-―−!]/, `${file}: "${text}"`);
    }
    // Property assignments that set visible text or an accessible name.
    for (const found of source.matchAll(/(?:textContent|aria-label|ariaLabel|title)['"]?\s*[=,:]\s*(?:\w+\s*\([^)]*,\s*)?(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g)) {
      assert.doesNotMatch(found[2], /[-‐-―−!]/, `${file}: "${found[2]}"`);
    }
  }
});
