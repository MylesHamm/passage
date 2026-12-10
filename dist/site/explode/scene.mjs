// The exploded home page. The top of the page is laid out inside one drawable
// canvas and drawn by WebGL as layers (renderer.mjs). Scrolling through the tall
// section scrubs one timeline T (0..1): the camera tilts and turns, the panels
// lift in a cascade, the land bands rise layer by layer from the coast up, then
// the camera keeps orbiting and dollies in toward the strait. A drag turns it
// further, a double click turns it back, and the toggle plays the timeline to
// either end until the next scroll. Every drawn piece tells the browser where it
// sits on screen, so links and the button stay clickable and focusable.
//
// The loop: ask for a paint, mark the pieces the browser says changed, upload
// those (uploads only work inside a paint event), then draw. Builds that send no
// paint event when nothing changed get a plain frame instead. Nothing runs while
// the section is off screen.
import { createRenderer } from './renderer.mjs';
import { SHEET, camera, clamp, cssMatrix, explodeFromScroll, fitScale, phase, screenMatrix, stepSpring } from './math.mjs';

const DEG = Math.PI / 180;
const TILT_MIN = 0.12, TILT_MAX = 1.3, YAW_TURN = 0.9;   // how far a drag may turn it (radians)
const LIFT = 70, STAGGER = 12, THICK = 8;          // CSS px at the end: height per layer (flat layouts), the cards' extra step, wall depth
const BAND_LIFT = 18, PANEL_Z = 320, CARD_STEP = 8;   // the map: each band's step, the panels' height over the top band, card stagger
// The timeline: each step is [start, length] in T. The camera tilts and turns in, then orbits on and dollies toward the strait.
const TURN = [0.02, 0.43], ORBIT = [0.6, 0.4];
const TILT_APART = 56 * DEG, YAW_APART = -30 * DEG, YAW_END = 15 * DEG, DOLLY = 1.25, STRAIT = [690, 400];
const BAND_AT = (i) => [0.22 + 0.05 * i, 0.25];     // band i rises after the one below it
const SLOT_AT = (s) => [0.1 + 0.05 * s, 0.25];      // panels: the hero, its figures and button, the section head, then each card
const TOGGLE_S = 1.5;                               // seconds the toggle takes to play the whole timeline
const RISE = { panel: 0, text: 6, proof: 10, card: 0, button: 20 };   // a panel kind's step above the panels' plane
const GROUND = new Set(['sea', 'band', 'label']);  // map pieces that lie on the terrain: no rect shadows
const DPR_CAP = 2, TEX_CAP = 4096, FAIL_MS = 3000;
const SUN = (() => { const v = [-0.38, -0.5, 0.78], l = Math.hypot(...v); return v.map(x => x / l); })();
const INTERACTIVE = 'a[href],button,input,select,textarea,label,summary,[contenteditable]';
const APART = 'Put it back together', TOGETHER = 'Take it apart';

// The alpha of a computed colour such as rgb(24, 24, 24), rgba(0, 0, 0, 0) or color(srgb 0 0 0 / 0.5).
const alphaOf = color => {
  if (!color || color === 'transparent') return 0;
  const parts = color.match(/[\d.]+%?/g) || [];
  return parts.length < 4 ? 1 : parseFloat(parts[3]) / (parts[3].endsWith('%') ? 100 : 1);
};
const radiusOf = (value, w, h) => {
  const r = parseFloat(value) || 0;
  return Math.min(value.endsWith('%') ? r / 100 * Math.min(w, h) : r, Math.min(w, h) / 2);
};

/**
 * Mounts the exploded view. Pieces are [{ el, depth, kind }] bottom to top inside the sheet; on the map, kinds are
 * 'sea', 'band' (with its topo `index`), 'label' (with `host`, a band index or -1 for the sea) and the panel kinds
 * ('panel', 'text', 'proof', 'button', 'card'). `grid` is topo.grid, for terrain shadows. Returns { destroy() }, or null after calling onFail.
 */
export function mountExplode({ section, stage, canvas, sheet, pieces, grid = null, toggle, onReady, onFail }) {
  let R = null;
  try { R = createRenderer(canvas); } catch { R = null; }
  if (!R) { onFail?.(new Error('The WebGL2 renderer could not start')); return null; }

  // Height at e = 1. On the map: the sea at 0, band i at (i + 1) steps, a label with its host, the panels above the
  // top band. A flat layout (no bands) lifts each piece by its depth.
  const map = pieces.some(p => p.kind === 'band');
  const bandTop = (1 + Math.max(-1, ...pieces.filter(p => p.kind === 'band').map(p => p.index ?? 0))) * BAND_LIFT;
  // Map cards step down the column (the top one highest), so a tilted card never rises over the one above it.
  let cards = 0;
  const cardCount = pieces.filter(p => p.kind === 'card').length;
  // A panel piece rides on the top of the rising terrain and lifts in two parts: its group's height (the hero, the
  // section head or the card itself) at the group's slot, then its own small step at its own slot, so text never
  // sinks into the panel it sits on and a panel that has not lifted yet is never buried by the bands.
  const panelOf = ({ kind, drop = 0, slot }, k, stagger) => {
    const group = kind === 'card' ? 3 + k : drop ? 2 : 0;
    return { base: PANEL_Z - drop, rise: (RISE[kind] ?? 0) + stagger, group, own: slot ?? (kind === 'proof' || kind === 'button' ? 1 : group) };
  };
  const liftOf = (piece) => {
    const { kind, depth = 0, index = 0, host = -1 } = piece;
    const k = kind === 'card' ? cards++ : 0, stagger = kind !== 'card' ? 0 : map ? CARD_STEP * (cardCount - 1 - k) : STAGGER * (k % 3);
    if (!map) return { lift: depth * LIFT + stagger };
    if (kind === 'sea') return { lift: 0 };
    if (kind === 'band') return { lift: (index + 1) * BAND_LIFT, index };
    if (kind === 'label') return { lift: (host + 1) * BAND_LIFT, host };
    const panel = panelOf(piece, k, stagger);
    return { lift: bandTop + panel.base + panel.rise, panel };
  };
  // Drawn bottom to top: the sea, its labels, each band then its labels, then the panels, lowest first.
  const rankOf = ({ kind, index = 0, host = -1 }, lift) => !map ? 0 : kind === 'sea' ? 0 : kind === 'band' ? 2 + 2 * index : kind === 'label' ? 3 + 2 * host : 1e4 + lift;
  const items = pieces.map(piece => {
    const height = liftOf(piece), { el, depth = 0, kind } = piece;
    return {
      el, depth, kind, ...height, rank: rankOf(piece, height.lift), layer: R.layer(), style: el.getAttribute('style'),
      ground: map ? GROUND.has(kind) : depth === 0, low: kind === 'band',   // bands are static fills: textures at 1x, not times DPR
      x: 0, y: 0, w: 0, h: 0, tw: 0, th: 0, radius: 0, alpha: 1, thick: 0, shadow: false, stale: true, up: false, css: '',
    };
  }).sort((a, b) => a.rank - b.rank);
  const terrain = grid && { grid, z: new Float32Array(16) };   // z[k]: top of band k - 1 (z[0], the sea, stays 0)
  const bandCount = bandTop / BAND_LIFT, bandZ = new Float32Array(Math.max(1, bandCount)), gap = new Float32Array(Math.max(1, bandCount));
  const byEl = new Map(items.map(p => [p.el, p]));
  const hasPaint = typeof canvas.requestPaint === 'function';

  // T springs toward the scroll (or plays toward the toggle's end); yaw and tilt are the drag's turn on top of the pose.
  const st = { T: 0, v: 0, yaw: 0, tilt: 0, yawT: 0, tiltT: 0 };
  let vw = canvas.clientWidth, vh = canvas.clientHeight, device = null;
  let scrollGoal = 0, override = null, overrideY = 0, drag = null, last = 0;
  let visible = false, pending = false, ticket = 0, layoutDirty = true, ready = false, dead = false, failTimer = 0;
  let probed = false, hit = 'none';

  const goal = () => override ?? scrollGoal;
  const progress = () => {
    const r = section.getBoundingClientRect(), span = r.height - stage.offsetHeight;
    return span > 0 ? clamp(-r.top / span) : 0;
  };
  const label = () => {
    const text = goal() > 0.5 ? APART : TOGETHER;
    if (toggle && toggle.textContent !== text) toggle.textContent = text;
  };
  const setOverride = value => { override = value; overrideY = scrollY; label(); };

  // Where each piece sits in the sheet (CSS px) and how it is drawn: from its computed style.
  function measure() {
    layoutDirty = false;
    for (const p of items) {
      const [x, y, w, h] = boxOf(p.el), cs = getComputedStyle(p.el);
      if (Math.abs(w - p.w) > 0.5 || Math.abs(h - p.h) > 0.5) p.stale = true;
      const solid = alphaOf(cs.backgroundColor) > 0.02 || cs.backgroundImage !== 'none';
      const flatPiece = p.kind === 'band' || p.kind === 'label', base = p.kind === 'sea' || (!map && !p.depth);
      Object.assign(p, {
        x, y, w, h, radius: flatPiece ? 0 : radiusOf(cs.borderTopLeftRadius, w, h), alpha: clamp(parseFloat(cs.opacity) || 0),
        thick: solid && !flatPiece ? (base ? THICK * 2 : THICK) : 0, shadow: !p.ground && (solid || cs.boxShadow !== 'none'),
      });
    }
  }
  // A piece's layout box in the sheet. Not getBoundingClientRect: inside the canvas that follows where the piece is drawn.
  function boxOf(el) {
    let x = 0, y = 0;
    for (let n = el; n && n !== sheet; n = n.offsetParent) { x += n.offsetLeft + (n === el ? 0 : n.clientLeft); y += n.offsetTop + (n === el ? 0 : n.clientTop); }
    return [x, y, ...sizeOf(el)];
  }
  // The exact border box size (offsetWidth rounds to whole px, which would stretch the picture a little).
  function sizeOf(el) {
    const cs = getComputedStyle(el), px = name => parseFloat(cs[name]) || 0;
    let w = parseFloat(cs.width), h = parseFloat(cs.height);
    if (cs.boxSizing !== 'border-box') {
      w += px('paddingLeft') + px('paddingRight') + px('borderLeftWidth') + px('borderRightWidth');
      h += px('paddingTop') + px('paddingBottom') + px('borderTopWidth') + px('borderBottomWidth');
    }
    return Math.abs(w - el.offsetWidth) < 1 && Math.abs(h - el.offsetHeight) < 1 ? [w, h] : [el.offsetWidth, el.offsetHeight];
  }

  // Changed pieces, and pieces whose upload size no longer matches the stage, get a fresh texture
  // (in motion a few percent off is fine; the flat page wants one texel per device pixel).
  const texScale = () => Math.min(devicePixelRatio || 1, DPR_CAP) * fitScale({ width: vw, height: vh });
  function upload() {
    const sharp = texScale(), fit = fitScale({ width: vw, height: vh }), slack = n => st.T > 0 ? Math.max(2, n * 0.03) : 0;
    let n = 0;
    for (const p of items) {
      if (!p.w || !p.h) continue;
      const f = Math.min(p.low ? fit : sharp, TEX_CAP / Math.max(p.w, p.h)), tw = Math.max(1, Math.round(p.w * f)), th = Math.max(1, Math.round(p.h * f));
      if (!p.stale && !p.again && Math.abs(tw - p.tw) <= slack(tw) && Math.abs(th - p.th) <= slack(th)) continue;
      try {
        R.upload(p.layer, p.el, tw, th);
        // At a new size the browser may still hand over the picture painted for the old one: take it again at the next paints.
        p.again = tw !== p.tw || th !== p.th ? 2 : Math.max(0, (p.again || 0) - 1);
        Object.assign(p, { tw, th, stale: false, up: true });
        n++;
      } catch { /* no snapshot yet: the next paint brings one */ }
    }
    if (items.some(p => p.again)) need();
    return n;
  }
  const allUp = () => items.every(p => p.up || !p.w || !p.h);

  // How hit testing follows the picture: 'geometry', 'transform' or 'none'. The current
  // API takes updateElementGeometry (a CSS transform there would also change the
  // uploaded picture). Earlier builds may lack it or ignore it: move the page piece to
  // a small box and ask what is under a spot inside that box and a spot it left
  // (fresh spots each time, as hit test results are cached).
  function probe() {
    probed = true;
    const api = typeof canvas.updateElementGeometry === 'function';
    if (R.generation === 'current') return api ? 'geometry' : 'none';
    if (!api) return 'transform';
    const page = items[0], box = canvas.getBoundingClientRect(), others = items.slice(1);
    const over = (x, y) => page.el.contains(document.elementFromPoint(box.left + x, box.top + y));
    const clear = (x, y) => box.top + y > 0 && y < innerHeight - box.top && !others.some(q => x > q.x - 8 && x < q.x + q.w + 8 && y > q.y - 8 && y < q.y + q.h + 8);
    try {
      canvas.updateElementGeometry(page.el, { canvasTransform: new DOMMatrix([0.02, 0, 0, 0.02, 2, 2]) });
      for (let y = 40; y < Math.min(page.h, vh); y += 48) for (let x = 40; x < Math.min(page.w, vw); x += 48) if (clear(x, y)) return over(3, 3) && !over(x, y) ? 'geometry' : 'transform';
      return 'transform';
    } catch { probed = false; return 'none'; }   // no snapshot yet: ask again at the next paint
  }

  // Tell the browser where each piece is drawn, so clicks and focus land on it.
  function place(vp) {
    for (const p of items) {
      if (!p.w || !p.h || hit === 'none') continue;
      const m = screenMatrix(vp, p.O, p.ex, p.ey, p.w, p.h, vw, vh);
      if (hit === 'geometry') { try { canvas.updateElementGeometry(p.el, { canvasTransform: new DOMMatrix(m) }); } catch { /* no snapshot yet: placed next frame */ } continue; }
      // Earlier builds: a CSS transform moves the hit box and leaves the picture alone.
      const css = `matrix3d(${cssMatrix(m, p.x, p.y).map(v => +v.toFixed(6)).join(',')})`;
      if (p.css !== css) { p.css = css; p.el.style.transformOrigin = '0 0'; p.el.style.transform = css; }
    }
  }

  // Each piece's height at timeline T, and the pose and light that go with it.
  function heights(T, turn) {
    let z = 0;
    for (let i = 0; i < bandCount; i++) { gap[i] = BAND_LIFT * phase(T, ...BAND_AT(i)); bandZ[i] = z += gap[i]; }
    for (const p of items) {
      if (!map) p.z = p.lift * turn;
      else if (p.kind === 'band') p.z = bandZ[p.index] ?? 0;
      else if (p.kind === 'label') p.z = p.host >= 0 ? bandZ[p.host] ?? 0 : 0;
      else if (p.panel) p.z = z + p.panel.base * phase(T, ...SLOT_AT(p.panel.group)) + p.panel.rise * phase(T, ...SLOT_AT(p.panel.own));
      else p.z = 0;
    }
  }

  function frame(now) {
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
    last = now;
    scrollGoal = explodeFromScroll(progress());
    const target = goal();
    // The toggle plays the timeline at a steady pace; the scroll is followed by a spring.
    if (override != null) { const step = dt / TOGGLE_S; st.T += clamp(target - st.T, -step, step); st.v = 0; }
    else [st.T, st.v] = stepSpring(st.T, st.v, target, dt);
    st.T = clamp(st.T, 0, 1);
    const ease = 1 - Math.exp(-dt * 10);
    st.yaw += (st.yawT - st.yaw) * ease; st.tilt += (st.tiltT - st.tilt) * ease;
    const settled = Math.abs(st.T - target) < 1e-3 && Math.abs(st.v) < 1e-3 && Math.abs(st.yaw - st.yawT) < 1e-4 && Math.abs(st.tilt - st.tiltT) < 1e-4;
    if (settled) Object.assign(st, { T: target, v: 0, yaw: st.yawT, tilt: st.tiltT });
    label();

    const T = st.T, turn = phase(T, ...TURN), orbit = phase(T, ...ORBIT);
    heights(T, turn);
    const drawn = [], corners = [], dpr = Math.min(devicePixelRatio || 1, DPR_CAP), k = texScale();
    // Flat and at rest, each piece lands on whole device pixels at its texture's own size, so the page is copied texel for texel.
    const snap = (v, size, half) => half + (Math.round((size / 2 + (v - half) * k / dpr) * dpr) / dpr - size / 2) * dpr / k;
    for (const p of items) {
      const z = p.z;
      p.flat = T === 0 && Math.abs(p.tw - p.w * k) <= 1 && Math.abs(p.th - p.h * k) <= 1;
      if (p.flat) Object.assign(p, { O: [snap(p.x, vw, SHEET.W / 2), snap(p.y, vh, SHEET.H / 2), 0], ex: [p.tw / k, 0, 0], ey: [0, p.th / k, 0] });
      else Object.assign(p, { O: [p.x, p.y, z], ex: [p.w, 0, 0], ey: [0, p.h, 0] });
      if (!p.up || !p.w || !p.h) continue;
      // A band's side fills the gap under it (the renderer scales extrude by e, here the turn).
      const extrude = p.kind === 'band' && turn > 0.01 ? (gap[p.index] ?? 0) / turn : 0;
      drawn.push({ layer: p.layer, O: p.O, ex: p.ex, ey: p.ey, thick: p.thick, radius: p.radius, alpha: p.alpha, shadow: p.shadow, extrude });
      corners.push([p.x, p.y, z], [p.x + p.w, p.y, z], [p.x, p.y + p.h, z], [p.x + p.w, p.y + p.h, z]);
    }
    // The pose: tilt and turn in, then orbit on and dolly toward the strait. The camera frames what is drawn
    // (the page piece spans the sheet, so at T = 0 this is the flat fit); a drag adds its turn on top.
    const cam = camera({
      e: turn, width: vw, height: vh, points: corners, zoom: 1 + (DOLLY - 1) * orbit, focus: [...STRAIT, bandTop / 2],
      yaw: YAW_APART * turn + (YAW_END - YAW_APART) * orbit + st.yaw * turn, tilt: clamp((TILT_APART + st.tilt) * turn, 0, TILT_MAX),
    });
    // The buffer follows the canvas box in device px; resizing clears it, so it happens right before drawing.
    const exact = device && dpr === devicePixelRatio && Math.abs(device.inline - vw * dpr) < 2 && Math.abs(device.block - vh * dpr) < 2;
    const bufW = Math.max(1, exact ? device.inline : Math.round(vw * dpr)), bufH = Math.max(1, exact ? device.block : Math.round(vh * dpr));
    if (canvas.width !== bufW || canvas.height !== bufH) { canvas.width = bufW; canvas.height = bufH; }
    if (terrain) for (let i = 1; i < terrain.z.length; i++) terrain.z[i] = bandZ[Math.min(i, bandCount) - 1] ?? 0;
    R.draw({ vp: cam.vp, eye: cam.eye, sun: SUN, e: turn, background: [0, 0, 0], items: drawn, terrain });
    place(cam.vp);
    section.dataset.e = T.toFixed(2);
    if (!ready) { ready = true; clearTimeout(failTimer); section.dataset.state = 'ready'; onReady?.(); }
    // Back at rest flat, a texture still sized for motion gets one more paint to upload at its exact size.
    const resample = T === 0 && items.some(p => p.up && p.w && !p.low && !p.flat && Math.max(p.w, p.h) * k <= TEX_CAP);
    if (!settled || drag || resample) need();
  }

  // One step of the loop, from a paint event (inPaint) or the plain frame fallback.
  function tick(wanted, inPaint) {
    if (dead || !visible) return;
    vw = canvas.clientWidth; vh = canvas.clientHeight;
    if (!vw || !vh) return;
    try {
      if (layoutDirty) measure();
      const uploaded = inPaint || !hasPaint ? upload() : 0;
      if (!allUp()) { need(); return; }   // draw nothing until every piece has a picture
      if (!probed) {
        hit = probe();
        if (!probed) { need(); return; }
        section.dataset.hit = hit;
      }
      if (wanted || uploaded || !ready) frame(performance.now());
    } catch (error) { fail(error); }
  }

  // Ask for a paint event; some builds send none when nothing changed, so fall back to a plain frame.
  function need() {
    if (dead || !visible || pending || document.hidden) return;
    pending = true;
    const mine = ++ticket, late = () => { if (pending && mine === ticket) { pending = false; tick(true, false); } };
    try { if (hasPaint) canvas.requestPaint(); } catch { /* the fallback below still runs */ }
    requestAnimationFrame(() => requestAnimationFrame(late));
    setTimeout(late, 90);
  }
  const onPaint = ev => {
    const wanted = pending;
    pending = false;
    for (const el of ev.changedElements || []) {
      const p = byEl.get(el) || byEl.get(el.closest?.('[drawable]'));
      if (p) p.stale = true;
      else for (const q of items) if (el.contains?.(q.el)) q.stale = true;   // the build named a container: refresh what it holds
      layoutDirty = true;
    }
    tick(wanted, true);
  };

  function armFail() {
    if (ready || failTimer) return;
    failTimer = setTimeout(() => { if (!ready) fail(new Error('Canvas uploads never succeeded')); }, FAIL_MS);
  }
  function fail(error) {
    if (dead) return;
    destroy();
    onFail?.(error);
  }

  // Input: scroll drives e, a drag turns, a double click turns back, the toggle overrides the scroll.
  const onScroll = () => {
    if (override != null && Math.abs(scrollY - overrideY) > 4) override = null;
    if (!visible) return;
    scrollGoal = explodeFromScroll(progress());
    label();
    need();
  };
  const onDown = ev => {
    if (ev.button !== 0 || ev.target.closest?.(INTERACTIVE)) return;   // links and buttons keep the press
    ev.preventDefault();
    try { canvas.setPointerCapture(ev.pointerId); } catch { /* the drag still works while over the canvas */ }
    drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, moved: 0 };
    section.dataset.turning = '';
  };
  const onMove = ev => {
    if (!drag || ev.pointerId !== drag.id) return;
    const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
    Object.assign(drag, { x: ev.clientX, y: ev.clientY, moved: drag.moved + Math.abs(dx) + Math.abs(dy) });
    if (drag.moved > 4 && goal() < 0.3) setOverride(0.3);   // a flat page has nothing to turn: play the timeline in a little
    st.yawT = clamp(st.yawT - dx * 0.004, -YAW_TURN, YAW_TURN);
    st.tiltT = clamp(st.tiltT - dy * 0.004, TILT_MIN - TILT_APART, TILT_MAX - TILT_APART);
    need();
  };
  const onUp = ev => {
    if (!drag || ev.pointerId !== drag.id) return;
    drag = null;
    delete section.dataset.turning;
    need();
  };
  const onDouble = ev => {
    if (ev.target.closest?.(INTERACTIVE)) return;
    st.yawT = 0; st.tiltT = 0; override = null;
    label();
    need();
  };
  const onToggle = () => {
    const apart = goal() > 0.5;
    setOverride(apart ? 0 : 1);
    if (apart) { st.yawT = 0; st.tiltT = 0; }
    need();
  };
  const onLost = ev => { ev.preventDefault(); fail(new Error('The WebGL context was lost')); };
  const onVisibility = () => need();

  const resize = new ResizeObserver(entries => {
    for (const entry of entries) {
      layoutDirty = true;
      if (entry.target !== canvas) continue;
      // The browser's own device pixel box: used only when it agrees with CSS size times DPR (emulators report CSS px).
      const box = entry.devicePixelContentBoxSize?.[0];
      device = box ? { inline: box.inlineSize, block: box.blockSize } : null;
    }
    need();
  });
  try { resize.observe(canvas, { box: 'device-pixel-content-box' }); } catch { resize.observe(canvas); }
  for (const p of items) resize.observe(p.el);
  const seen = new IntersectionObserver(entries => {
    visible = entries[entries.length - 1].isIntersecting;
    if (visible) { last = 0; armFail(); need(); }
  });
  seen.observe(section);

  canvas.addEventListener('paint', onPaint);
  canvas.addEventListener('pointerdown', onDown, true);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  canvas.addEventListener('dblclick', onDouble);
  canvas.addEventListener('webglcontextlost', onLost);
  toggle?.addEventListener('click', onToggle);
  addEventListener('scroll', onScroll, { passive: true });
  document.addEventListener('visibilitychange', onVisibility);
  scrollGoal = explodeFromScroll(progress());
  label();

  function destroy() {
    if (dead) return;
    dead = true;
    clearTimeout(failTimer);
    resize.disconnect();
    seen.disconnect();
    canvas.removeEventListener('paint', onPaint);
    canvas.removeEventListener('pointerdown', onDown, true);
    canvas.removeEventListener('pointermove', onMove);
    canvas.removeEventListener('pointerup', onUp);
    canvas.removeEventListener('pointercancel', onUp);
    canvas.removeEventListener('dblclick', onDouble);
    canvas.removeEventListener('webglcontextlost', onLost);
    toggle?.removeEventListener('click', onToggle);
    removeEventListener('scroll', onScroll);
    document.removeEventListener('visibilitychange', onVisibility);
    delete section.dataset.turning;
    // Hand each piece back with the style attribute it came with.
    for (const p of items) if (p.css) { if (p.style == null) p.el.removeAttribute('style'); else p.el.setAttribute('style', p.style); }
    try { R.dispose(); } catch { /* the canvas is going away */ }
  }
  return { destroy };
}
