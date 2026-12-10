// Contour bands of the Strait of Hormuz for the topographic home page. Pure: it
// takes the terrain heights (256 x 256 Uint16, metres, row 0 north, sea = 0) and
// returns, per height level, closed and lightly smoothed SVG rings, plus the
// coastline, a coarse band count grid for terrain shadows and the projection
// that places a longitude and latitude on the sheet. No DOM, so Node tests it.
//
// The grid is Web Mercator, zoom 8, tiles 166 to 170 by 106 to 110 (the terrain
// scene `hormuz`). The sheet shows all 256 columns, 5 px each, and the 152 rows
// centred on the strait. Samples sit at cell centres.
import { SHEET } from './math.mjs';

/** Contour levels in metres: band i is the land at or above LEVELS[i]. */
export const LEVELS = [1, 100, 300, 600, 1000, 1500, 2000, 2500, 3000];
const SIZE = 256, ZOOM = 8, ORIGIN = [166, 106], SPAN = 4, CENTER = [56.25, 26.57];
const SPECK = 3, SMOOTH = 2, STEP = 2;   // drop rings under 3 cells; Chaikin passes; px between kept points

// Fractional grid column and row of a longitude and latitude.
const gridOf = (lon, lat) => {
  const n = 2 ** ZOOM, s = Math.sin(lat * Math.PI / 180);
  const x = (lon + 180) / 360 * n, y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n;
  return [(x - ORIGIN[0]) / SPAN * (SIZE - 1), (y - ORIGIN[1]) / SPAN * (SIZE - 1)];
};
const round = v => Math.round(v * 10) / 10;

/**
 * Contour bands, coastline, shadow grid and projection for `sheet`:
 * { bands: [{ index, level, x, y, w, h, d }], coast, grid: { w, h, data, rect }, project(lon, lat), atSea(lon, lat), levelAt(x, y) }.
 * Band paths are even odd, in band local px (relative to the band's x, y); coast is in sheet px.
 */
export function buildTopo(heights, sheet = SHEET) {
  const cell = sheet.W / SIZE, rows = Math.round(sheet.H / cell);
  const r0 = Math.max(0, Math.min(SIZE - rows, Math.round(gridOf(...CENTER)[1] - (rows - 1) / 2)));
  const height = (c, r) => heights[Math.max(0, Math.min(SIZE - 1, r)) * SIZE + Math.max(0, Math.min(SIZE - 1, c))];

  // The field the contours run on: the crop, one ring of real or repeated samples
  // past each edge, and an outer ring below every level, so all rings close just
  // off the sheet and are then clamped to its edge (bands that run off stay filled).
  const GW = SIZE + 4, GH = rows + 4, field = new Float32Array(GW * GH);
  for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
    field[j * GW + i] = i === 0 || j === 0 || i === GW - 1 || j === GH - 1 ? -1 : height(i - 2, r0 + j - 2);
  }
  const px = i => cell * (i - 2) + cell / 2;
  const nH = GW * GH, slotA = new Int32Array(2 * nH), slotB = new Int32Array(2 * nH);

  // Marching squares at one level: closed rings of [x, y] points in sheet px.
  function contour(level) {
    const L = level - 0.5, segs = [];
    slotA.fill(-1); slotB.fill(-1);
    const add = (a, b) => {
      const s = segs.length / 2;
      segs.push(a, b);
      for (const e of [a, b]) if (slotA[e] < 0) slotA[e] = s; else slotB[e] = s;
    };
    for (let j = 0; j < GH - 1; j++) for (let i = 0; i < GW - 1; i++) {
      const a = j * GW + i, tl = field[a] >= L, tr = field[a + 1] >= L, br = field[a + GW + 1] >= L, bl = field[a + GW] >= L;
      const code = tl << 3 | tr << 2 | br << 1 | bl;
      if (code === 0 || code === 15) continue;
      const T = a, B = a + GW, Lf = nH + a, R = nH + a + 1;   // edge ids: horizontal by their left sample, vertical by their top
      const mid = (field[a] + field[a + 1] + field[a + GW] + field[a + GW + 1]) / 4 >= L;
      switch (code) {
        case 1: case 14: add(Lf, B); break;
        case 2: case 13: add(B, R); break;
        case 3: case 12: add(Lf, R); break;
        case 4: case 11: add(T, R); break;
        case 6: case 9: add(T, B); break;
        case 7: case 8: add(T, Lf); break;
        case 5: if (mid) { add(T, Lf); add(B, R); } else { add(T, R); add(Lf, B); } break;
        case 10: if (mid) { add(T, R); add(Lf, B); } else { add(T, Lf); add(B, R); } break;
      }
    }
    const point = e => {
      const vertical = e >= nH, a = vertical ? e - nH : e, b = vertical ? a + GW : a + 1;
      const t = (L - field[a]) / (field[b] - field[a]), i = a % GW, j = (a - i) / GW;
      return vertical ? [px(i), px(j) + t * cell] : [px(i) + t * cell, px(j)];
    };
    const seen = new Uint8Array(segs.length / 2), rings = [];
    for (let s = 0; s < seen.length; s++) {
      if (seen[s]) continue;
      seen[s] = 1;
      const start = segs[2 * s], ring = [point(start)];
      let e = segs[2 * s + 1], at = s;
      while (e !== start) {
        ring.push(point(e));
        const next = slotA[e] === at ? slotB[e] : slotA[e];
        if (next < 0 || seen[next]) break;
        seen[next] = 1;
        e = segs[2 * next] === e ? segs[2 * next + 1] : segs[2 * next];
        at = next;
      }
      if (Math.abs(area(ring)) >= SPECK * cell * cell) rings.push(finish(ring, sheet));
    }
    return rings;
  }

  const bands = [];
  let coast = '';
  LEVELS.forEach((level, index) => {
    const rings = contour(level);
    if (!rings.length) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const ring of rings) for (const [x, y] of ring) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    x0 = Math.max(0, Math.floor(x0 - 2)); y0 = Math.max(0, Math.floor(y0 - 2));
    x1 = Math.min(sheet.W, Math.ceil(x1 + 2)); y1 = Math.min(sheet.H, Math.ceil(y1 + 2));
    const d = rings.map(ring => 'M' + ring.map(([x, y]) => `${round(x - x0)} ${round(y - y0)}`).join('L') + 'Z').join('');
    bands.push({ index, level, x: x0, y: y0, w: x1 - x0, h: y1 - y0, d });
    if (index === 0) coast = coastline(rings, sheet);
  });

  // Band count per cell: 0 at sea, k inside bands 0 to k - 1.
  const data = new Uint8Array(SIZE * rows);
  for (let r = 0; r < rows; r++) for (let c = 0; c < SIZE; c++) {
    const h = height(c, r0 + r);
    let k = 0;
    while (k < LEVELS.length && h >= LEVELS[k]) k++;
    data[r * SIZE + c] = k;
  }
  const grid = { w: SIZE, h: rows, data, rect: [0, 0, SIZE * cell, rows * cell] };
  return {
    bands, coast, grid,
    /** Sheet px [x, y] of a longitude and latitude, on the same mapping as the bands. */
    project(lon, lat) { const [c, r] = gridOf(lon, lat); return [cell * c + cell / 2, cell * (r - r0) + cell / 2]; },
    /** True when the nearest terrain sample to the point is sea (false off the grid). */
    atSea(lon, lat) {
      const [c, r] = gridOf(lon, lat).map(Math.round);
      return c >= 0 && r >= 0 && c < SIZE && r < SIZE && heights[r * SIZE + c] === 0;
    },
    /** Band count at a sheet point: 0 at sea, k when it lies inside bands 0 to k - 1. */
    levelAt(x, y) {
      const c = Math.floor(x / cell), r = Math.floor(y / cell);
      return c >= 0 && r >= 0 && c < SIZE && r < rows ? data[r * SIZE + c] : 0;
    },
  };
}

/** Fetches the terrain heights and builds the topography (see buildTopo). */
export async function loadTopo(url = new URL('../../terrain/assets/hormuz-dem.bin', import.meta.url), sheet = SHEET) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Terrain heights did not load (${response.status})`);
  const buffer = await response.arrayBuffer(), view = new DataView(buffer), heights = new Uint16Array(buffer.byteLength / 2);
  for (let i = 0; i < heights.length; i++) heights[i] = view.getUint16(i * 2, true);   // little endian on any machine
  return buildTopo(heights, sheet);
}

function area(ring) {
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) s += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]);
  return s / 2;
}
// Smooth (Chaikin), thin to about STEP px between points and clamp to the sheet.
function finish(ring, sheet) {
  for (let pass = 0; pass < SMOOTH; pass++) {
    const out = [];
    for (let i = 0; i < ring.length; i++) {
      const [ax, ay] = ring[i], [bx, by] = ring[(i + 1) % ring.length];
      out.push([0.75 * ax + 0.25 * bx, 0.75 * ay + 0.25 * by], [0.25 * ax + 0.75 * bx, 0.25 * ay + 0.75 * by]);
    }
    ring = out;
  }
  const kept = [];
  for (const p of ring) {
    const q = [Math.max(0, Math.min(sheet.W, p[0])), Math.max(0, Math.min(sheet.H, p[1]))], last = kept[kept.length - 1];
    if (!last || Math.hypot(q[0] - last[0], q[1] - last[1]) >= STEP) kept.push(q);
  }
  return kept;
}
// The level 1 rings as open lines that leave out the stretches running along the sheet's edge.
function coastline(rings, sheet) {
  const onEdge = ([x, y]) => x <= 0 || y <= 0 || x >= sheet.W || y >= sheet.H;
  let d = '';
  for (const ring of rings) {
    if (!ring.some(onEdge)) { d += 'M' + ring.map(([x, y]) => `${round(x)} ${round(y)}`).join('L') + 'Z'; continue; }
    // Start just after an edge point, so every run of inland points is drawn whole.
    const start = ring.findIndex(onEdge), n = ring.length;
    let run = [], inland = 0;
    for (let k = 1; k <= n; k++) {
      const p = ring[(start + k) % n];
      if (!onEdge(p)) { run.push(p); inland++; continue; }
      if (inland) d += 'M' + [...run, p].map(([x, y]) => `${round(x)} ${round(y)}`).join('L');
      run = [p]; inland = 0;
    }
  }
  return d;
}
