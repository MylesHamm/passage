// Pure geometry for the exploded home page: the sheet's size, the camera, the
// matrix that tells the browser where a drawn piece sits (for hit testing), the
// scroll to explode curve and a spring. No DOM, so Node can test all of it.
//
// World units are CSS px of the sheet: x right, y down (like the DOM), z up out
// of the sheet toward the viewer. Matrices are column major Float32Array(16).

/** The sheet's layout size in CSS px. */
export const SHEET = Object.freeze({ W: 1280, H: 760 });
/** Vertical field of view in radians: narrow, so the tilted page keeps its shape. */
export const FOV = 0.5;
/** Share of the stage the flat sheet fills at e = 0, and the exploded stack at e = 1. */
export const MARGIN = 0.92, MARGIN_APART = 0.9;

/** x limited to lo..hi. */
export const clamp = (x, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
/** a + (b - a) * t. */
export const lerp = (a, b, t) => a + (b - a) * t;
/** Smoothstep of t over 0..1 (0 below, 1 above, eased between). */
export const smooth = t => { t = clamp(t); return t * t * (3 - 2 * t); };

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };

/** A perspective projection matrix (WebGL clip space, depth -1..1). */
export function perspective(fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2), m = new Float32Array(16);
  m[0] = f / aspect; m[5] = f; m[10] = (far + near) / (near - far); m[11] = -1; m[14] = 2 * far * near / (near - far);
  return m;
}

/**
 * A view matrix for a camera at eye looking at target, with `up` toward the top
 * of the screen. Screen right is (eye - target) x up, so the y down sheet seen
 * from +z with up [0, -1, 0] reads left to right, not mirrored.
 */
export function lookAt(eye, target, up) {
  const d = unit(sub(eye, target)), r = unit(cross(d, up)), u = cross(r, d), m = new Float32Array(16);
  for (let i = 0; i < 3; i++) { m[i * 4] = r[i]; m[i * 4 + 1] = u[i]; m[i * 4 + 2] = d[i]; }
  m[12] = -dot(r, eye); m[13] = -dot(u, eye); m[14] = -dot(d, eye); m[15] = 1;
  return m;
}

/** The product a * b of two column major 4x4 matrices (b applies first). */
export function multiply(a, b) {
  const m = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    m[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  }
  return m;
}

/** Clip coordinates [x, y, z, w] of a world point (w = 1) or a direction (w = 0). */
export function transform(m, p, w = 1) {
  return [0, 1, 2, 3].map(r => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r] * w);
}

/** Where a world point lands on a width x height canvas: [x, y] CSS px from its top left, then clip w (> 0 in front). */
export function project(m, p, width, height) {
  const c = transform(m, p);
  return [(c[0] / c[3] + 1) / 2 * width, (1 - c[1] / c[3]) / 2 * height, c[3]];
}

/** The timeline position 0..1 for scroll progress p 0..1: the scroll itself, clamped (each step eases with phase). */
export function explodeFromScroll(p) { return clamp(p); }

/** How far along a step that runs from `start` for `length` of the timeline T is: 0 before, 1 after, eased between. */
export const phase = (T, start, length) => smooth((T - start) / length);

/** The scale that fits `sheet` inside `stage` ({ width, height }), filling `margin` of the limiting side. */
export function fitScale(stage, sheet = SHEET, margin = MARGIN) {
  return margin * Math.min(stage.width / sheet.W, stage.height / sheet.H);
}

/** One spring step toward target over dt seconds: [x, v]. A damping ratio near 1 keeps overshoot under 1%. */
export function stepSpring(x, v, target, dt, omega = 9, zeta = 0.9) {
  const n = Math.max(1, Math.ceil(dt * 240)), h = dt / n;   // small fixed steps stay stable at any frame rate
  for (let i = 0; i < n; i++) { v += (-2 * zeta * omega * v - omega * omega * (x - target)) * h; x += v * h; }
  return [x, v];
}

/** Direction from the target to the eye and the screen's up, for a turn of yaw about z and a tilt away from head on. */
export function orbit(yaw, tilt) {
  const st = Math.sin(tilt), ct = Math.cos(tilt), sy = Math.sin(yaw), cy = Math.cos(yaw);
  return { dir: [st * sy, st * cy, ct], up: [-ct * sy, -ct * cy, st] };
}

/**
 * The camera on a width x height stage, turned by yaw and tilt (radians). At e = 0
 * it looks straight down so the sheet sits centred at fitScale, exactly like a
 * page; as e rises it keeps the sheet and the top of the lifted stack (z = top)
 * framed, easing from MARGIN to MARGIN_APART. `points` (world points to frame,
 * such as the corners of every drawn piece) replaces that box when given; a zoom
 * above 1 then dollies in toward `focus`, only as far as keeps every point on the
 * stage. Returns { vp, view, proj, eye, target, scale }.
 */
export function camera({ e = 0, yaw = 0, tilt = 0, zoom = 1, focus = null, width, height, top = 0, points = null, fov = FOV }) {
  const k = smooth(e), aspect = width / height, t = Math.tan(fov / 2), scale = fitScale({ width, height });
  const D0 = height / 2 / t / scale, flat = [SHEET.W / 2, SHEET.H / 2, 0];
  const { dir, up } = orbit(yaw, tilt), right = unit(cross(dir, up));
  const proj = perspective(fov, aspect, D0 * 0.2, D0 * 6);
  const build = (target, D) => {
    const eye = target.map((v, i) => v + dir[i] * D), view = lookAt(eye, target, up);
    return { vp: multiply(proj, view), view, proj, eye, target, scale };
  };
  if (k < 1e-4) return build(flat, D0);
  // Frame the stack at every step: recentre on its projected box and scale the distance, a few times over.
  // Head on with top 0 this lands exactly on the flat view, so the motion has no jump.
  const margin = lerp(MARGIN, MARGIN_APART, k), corners = points || [];
  if (!points) for (const z of [0, top]) for (const x of [0, SHEET.W]) for (const y of [0, SHEET.H]) corners.push([x, y, z]);
  let target = [SHEET.W / 2, SHEET.H / 2, top / 2], D = D0;
  for (let i = 0; i < 5; i++) {
    const { vp } = build(target, D);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const c of corners) {
      const q = transform(vp, c), x = q[0] / q[3], y = q[1] / q[3];
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    const cx = (x0 + x1) / 2 * D * t * aspect, cy = (y0 + y1) / 2 * D * t;
    target = target.map((v, j) => v + right[j] * cx + up[j] * cy);
    D *= Math.max((x1 - x0) / 2, (y1 - y0) / 2) / margin;
  }
  // Dolly toward the focus, easing the zoom back until nothing framed leaves the stage.
  for (let z = zoom, i = 0; focus && z > 1.002 && i < 8; z = 1 + (z - 1) * 0.7, i++) {
    const near = target.map((v, j) => lerp(v, focus[j], 1 - 1 / z)), view = build(near, D / z);
    if (corners.every(c => { const q = transform(view.vp, c); return Math.abs(q[0] / q[3]) < 0.98 && Math.abs(q[1] / q[3]) < 0.98; })) return view;
  }
  return build(target, D);
}

/**
 * The matrix (16 numbers, column major) taking an element's own CSS px
 * (0..w, 0..h) to canvas CSS px, for a piece drawn at corner O with edges ex and
 * ey under vp on a width x height canvas: updateElementGeometry's canvasTransform.
 */
export function screenMatrix(vp, O, ex, ey, w, h, width, height) {
  const cols = [transform(vp, ex.map(v => v / (w || 1)), 0), transform(vp, ey.map(v => v / (h || 1)), 0), null, transform(vp, O, 1)];
  const m = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0];
  for (const c of [0, 1, 3]) {
    const q = cols[c];
    m[c * 4] = (q[0] + q[3]) / 2 * width; m[c * 4 + 1] = (q[3] - q[1]) / 2 * height; m[c * 4 + 3] = q[3];
  }
  return m;
}

/** screenMatrix shifted by the element's layout offset (x, y) in the canvas: a CSS transform (origin 0 0) for builds without updateElementGeometry. */
export function cssMatrix(m, x, y) {
  const out = m.slice();
  for (const c of [0, 1, 3]) { out[c * 4] -= x * m[c * 4 + 3]; out[c * 4 + 1] -= y * m[c * 4 + 3]; }
  return out;
}
