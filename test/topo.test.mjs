import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {SHEET} from '../dist/site/explode/math.mjs';

const topoFile = fileURLToPath(new URL('../dist/site/explode/topo.mjs', import.meta.url));
const demFile = fileURLToPath(new URL('../dist/terrain/assets/hormuz-dem.bin', import.meta.url));
const topo = existsSync(topoFile) ? await import(topoFile) : null;
const need = (name, body) => test(name, t => topo ? body(topo, t) : t.skip('dist/site/explode/topo.mjs does not exist yet'));

// A 256 by 256 grid of heights from a function of (column, row).
const grid = height => {
  const data = new Uint16Array(65536);
  for (let r = 0; r < 256; r++) for (let c = 0; c < 256; c++) data[r * 256 + c] = height(c, r);
  return data;
};
const real = () => {
  const bytes = readFileSync(demFile);
  return new Uint16Array(bytes.buffer, bytes.byteOffset, 65536);
};

need('a cone gives nested bands with shrinking bounding boxes', ({buildTopo, LEVELS}) => {
  // A peak at the grid centre, 3200 m high, falling 40 m per cell.
  const {bands} = buildTopo(grid((c, r) => Math.max(0, Math.round(3200 - 40 * Math.hypot(c - 128, r - 128)))));
  assert.ok(bands.length >= 6, 'expected many bands, got ' + bands.length);
  for (let i = 1; i < bands.length; i++) {
    assert.ok(bands[i].level > bands[i - 1].level);
    assert.ok(bands[i].w <= bands[i - 1].w + 1e-6 && bands[i].h <= bands[i - 1].h + 1e-6, `band ${i} is larger than band ${i - 1}`);
    assert.ok(bands[i].w < bands[i - 1].w, `band ${i} did not shrink`);
  }
  for (const band of bands) {
    assert.ok(LEVELS.includes(band.level));
    assert.ok(typeof band.d === 'string' && band.d.length > 10);
  }
});

need('a flat sea gives no bands', ({buildTopo}) => {
  const result = buildTopo(new Uint16Array(65536));
  assert.equal(result.bands.length, 0);
  assert.ok(result.grid.data.every(v => v === 0));
});

need('a block touching the edge stays filled to the edge', ({buildTopo}) => {
  // Land over the whole left half: the band must reach the sheet's left edge.
  const {bands, grid: g} = buildTopo(grid(c => c < 128 ? 500 : 0));
  assert.ok(bands.length >= 1);
  const first = bands[0];
  assert.ok(first.x <= 0.0001 || first.x <= 2, 'band starts away from the left edge: ' + first.x);
  assert.ok(first.y <= 2 && first.y + first.h >= 760 - 2, `band does not span the sheet height: ${first.y}..${first.y + first.h}`);
  // The shadow grid agrees: left cells are land, right cells are sea.
  const row = Math.floor(g.h / 2);
  assert.ok(g.data[row * g.w] > 0 && g.data[row * g.w + g.w - 1] === 0);
});

need('the real DEM builds bands, places known sites and stays inside the sheet', ({buildTopo}) => {
  const t = buildTopo(real());
  assert.ok(t.bands.length >= 4);
  for (const band of t.bands) {
    assert.ok(band.w > 0 && band.h > 0 && band.d.length > 20);
    assert.ok(band.x >= -0.001 && band.y >= -0.001 && band.x + band.w <= 1280 + 0.001 && band.y + band.h <= 760 + 0.001, `band ${band.index} leaves the sheet`);
  }
  assert.ok(t.coast.length > 100);
  const inside = ([x, y]) => x >= 0 && x <= 1280 && y >= 0 && y <= 760;
  const places = [
    ['Bandar Abbas', 56.27, 27.18, false],
    ['Qeshm Island', 55.9, 26.8, false],
    ['the strait centre', 56.45, 26.55, true],
  ];
  for (const [name, lon, lat, sea] of places) {
    assert.ok(inside(t.project(lon, lat)), `${name} projects outside the sheet`);
    assert.equal(t.atSea(lon, lat), sea, `${name} should be ${sea ? 'at sea' : 'on land'}`);
  }
  // North is up and east is right.
  const [ax, ay] = t.project(56.27, 27.18), [bx, by] = t.project(56.45, 26.55);
  assert.ok(ay < by && bx > ax);
});

need('the real DEM builds in under 200 ms', ({buildTopo}) => {
  const heights = real();
  buildTopo(heights);   // warm up the compiler
  const start = performance.now();
  buildTopo(heights);
  const took = performance.now() - start;
  assert.ok(took < 200, `buildTopo took ${took.toFixed(0)} ms`);
});

// Geography check: the labels the home page places (SEAS and PLACES in home-explode.mjs)
// must sit where the places are, which the DEM confirms as land or sea.
const homeSource = readFileSync(fileURLToPath(new URL('../dist/site/explode/home-explode.mjs', import.meta.url)), 'utf8');
const table = name => [...homeSource.match(new RegExp(`const ${name} = \\[(.*)\\];`))[1].matchAll(/\['([^']+)', ([\d.]+), ([\d.]+)\]/g)].map(m => [m[1], +m[2], +m[3]]);
// Real positions, with how far (degrees) a label may sit from them: areas are given a wide margin.
const KNOWN = {'Bandar Abbas': [56.27, 27.18, 0.1], Qeshm: [55.9, 26.8, 0.3], Khasab: [56.25, 26.18, 0.1], 'Strait of Hormuz': [56.45, 26.55, 0.3],
  Iran: [55.5, 28.0, 1.2], Oman: [56.2, 24.5, 1.5], UAE: [54.5, 24.5, 1.5], 'Persian Gulf': [54.5, 26.5, 2.0], 'Gulf of Oman': [58.0, 25.0, 1.5]};

need('label sites sit on the right side of the coast and near their real places', ({buildTopo}) => {
  const t = buildTopo(real());
  const seas = table('SEAS'), places = table('PLACES');
  assert.ok(seas.length >= 3 && places.length >= 6);
  for (const [name, lon, lat] of seas) assert.equal(t.atSea(lon, lat), true, `${name} (${lon}, ${lat}) should be at sea`);
  for (const [name, lon, lat] of places) assert.equal(t.atSea(lon, lat), false, `${name} (${lon}, ${lat}) should be on land`);
  for (const [name, lon, lat] of [...seas, ...places]) {
    assert.ok(KNOWN[name], `no reference position for ${name}`);
    const [kLon, kLat, tolerance] = KNOWN[name];
    assert.ok(Math.abs(lon - kLon) <= tolerance && Math.abs(lat - kLat) <= tolerance, `${name} at ${lon}, ${lat} is far from ${kLon}, ${kLat}`);
    const [x, y] = t.project(lon, lat);
    assert.ok(x > 40 && x < 1240 && y > 20 && y < 740, `${name} is too near the sheet edge`);
  }
});
