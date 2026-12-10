// The top of the home page, drawn into one canvas (HTML-in-Canvas) and pulled
// apart in 3D as the reader scrolls. The existing nodes are moved, never
// cloned, because home.mjs fills them by id; anything that goes wrong puts
// every node back where it was, so the page is then the ordinary page. The
// renderer loads only where the feature exists, so other browsers fetch none of it.
import { explodeSupport } from './support.mjs';

// Places named on the map, [text, longitude, latitude]; each sits on the highest band that holds it, or on the sea.
const SEAS = [['Persian Gulf', 55.6, 26.25], ['Strait of Hormuz', 56.6, 26.45], ['Gulf of Oman', 57.05, 25.75]];
const PLACES = [['Iran', 56.6, 27.65], ['Qeshm', 55.9, 26.82], ['Bandar Abbas', 56.27, 27.18], ['Khasab', 56.25, 26.18], ['Oman', 56.2, 25.85], ['UAE', 55.75, 25.3]];
const RAMP = ['#1f1f1f', '#6b6b6b'];
const NS = 'http://www.w3.org/2000/svg';
const shade = t => { const a = parseInt(RAMP[0].slice(1), 16), b = parseInt(RAMP[1].slice(1), 16); return '#' + [16, 8, 0].map(sh => Math.round(((a >> sh) & 255) * (1 - t) + ((b >> sh) & 255) * t).toString(16).padStart(2, '0')).join(''); };
const cut = node => { const mark = document.createComment(''); node.replaceWith(mark); return mark; };

/** Builds the canvas section in place of the hero and the overview cards; returns the section, or null for the ordinary page. */
export function explodeHome() {
  if (!explodeSupport()) return null;
  const hero = document.querySelector('.page-hero'), why = document.querySelector('[aria-labelledby=why-title]');
  const heroBody = hero?.querySelector('.container'), head = why?.querySelector('.section-head'), bento = why?.querySelector('.bento');
  const cards = [...(bento?.querySelectorAll(':scope > .bento-card') ?? [])];
  const parts = {
    eyebrow: heroBody?.querySelector('#hero-eyebrow'), title: heroBody?.querySelector('#hero-title'), sub: heroBody?.querySelector('.hero-sub'),
    button: heroBody?.querySelector('.hero-actions .button'), proof: [...(heroBody?.querySelectorAll('.proof > li') ?? [])],
  };
  if (!heroBody || !head || cards.length !== 5 || !parts.eyebrow || !parts.title || !parts.sub || !parts.button || parts.proof.length !== 3) return null;

  // What to undo: where each moved node sat, and the entrance attributes taken off.
  const undo = [], motion = [], marked = [];
  const stash = node => { for (const el of [node, ...node.querySelectorAll('[data-motion]')]) if (el.hasAttribute('data-motion')) { motion.push([el, [...el.attributes].map(a => [a.name, a.value])]); el.removeAttribute('data-motion'); } };
  const section = document.createElement('section');
  let controller = null, done = false;
  const restore = () => {
    if (done) return;
    done = true;
    try { controller?.destroy(); } catch { /* the page is being put back regardless */ }
    for (const [mark, node] of undo.reverse()) mark.replaceWith(node);
    // Every attribute goes back in its old order, so the markup reads as it did.
    for (const [el, attributes] of motion) { for (const { name } of [...el.attributes]) el.removeAttribute(name); for (const [name, value] of attributes) el.setAttribute(name, value); }
    for (const el of marked) el.removeAttribute('drawable');
    section.remove();
  };
  const fail = error => { restore(); if (error) console.warn('Passage: the exploded view is off, showing the ordinary page.', error); };

  try {
    section.className = 'explode';
    section.id = 'explode';
    section.setAttribute('aria-label', 'Passage overview, drawn in a canvas');
    section.dataset.state = 'loading';
    section.innerHTML = '<div class="explode-stage"><canvas class="explode-canvas" content="drawable" layoutsubtree tabindex="-1"><div class="explode-sheet"><div class="explode-page" drawable></div><div class="explode-left"><div class="explode-group"><div class="explode-panel"></div></div><div class="explode-group"><div class="explode-panel"></div></div></div><div class="explode-right"></div></div></canvas>'
      + '<div class="explode-bar"><button type="button" class="chip explode-toggle">Take it apart</button><span class="explode-hint">Drag to turn. Scroll to pull apart.</span></div></div>';
    const stage = section.querySelector('.explode-stage'), canvas = section.querySelector('canvas'), sheet = section.querySelector('.explode-sheet');
    const [page, left, right] = sheet.children, [heroGroup, headGroup] = left.children, toggle = section.querySelector('.explode-toggle');

    hero.before(section);
    // The hero's content, the section head and the cards move in; the emptied sections leave the flow.
    for (const node of [heroBody, head, bento]) undo.push([cut(node), node]);
    undo.push([cut(hero), hero], [cut(why), why]);
    heroGroup.append(heroBody);
    headGroup.append(head);
    right.append(bento);
    for (const node of [heroBody, head, bento]) stash(node);

    // The topographic map: the sea sheet, one drawable per contour band and the place labels, then the panels above it.
    Promise.all([import('./scene.mjs'), import('./topo.mjs')]).then(async ([{ mountExplode }, { loadTopo }]) => {
      const topo = await loadTopo();
      if (done) return;
      const pieces = [], add = (el, depth, kind, extra = {}) => { el.setAttribute('drawable', ''); marked.push(el); pieces.push({ el, depth, kind, ...extra }); };
      const svg = (w, h, inner) => { const el = document.createElementNS(NS, 'svg'); el.setAttribute('width', w); el.setAttribute('height', h); el.setAttribute('viewBox', `0 0 ${w} ${h}`); el.setAttribute('aria-hidden', 'true'); el.innerHTML = inner; return el; };
      const cell = (x, y) => { const { w, h, data, rect: [x0, y0, x1, y1] } = topo.grid, i = Math.floor((x - x0) / (x1 - x0) * w), j = Math.floor((y - y0) / (y1 - y0) * h); return i < 0 || j < 0 || i >= w || j >= h ? 0 : data[j * w + i]; };
      // Sea: a graticule every half degree and the coastline.
      let lines = '';
      for (let lon = 53.5; lon <= 59; lon += .5) { const x = topo.project(lon, 26.5)[0].toFixed(1); lines += `M${x} 0V760`; }
      for (let lat = 25.5; lat <= 28; lat += .5) { const y = topo.project(55, lat)[1].toFixed(1); lines += `M0 ${y}H1280`; }
      page.append(svg(1280, 760, `<path d="${lines}" fill="none" stroke="#ffffff0f" stroke-width="1"/><path d="${topo.coast}" fill="none" stroke="#ffffff2e" stroke-width="1"/>`));
      add(page, 0, 'sea');
      const labels = new Map();
      // A label rides on the highest band anywhere under its text, so no band above it can cover a letter.
      const highest = (x, y) => { let k = 0; for (let dx = -64; dx <= 64; dx += 4) for (const dy of [-6, 0, 6]) k = Math.max(k, cell(x + dx, y + dy)); return k; };
      const place = ([text, lon, lat], sea) => {
        const [x, y] = topo.project(lon, lat), k = highest(x, y), el = document.createElement('div');
        el.className = 'explode-label';
        el.dataset.on = sea ? 'sea' : 'land';
        el.textContent = text;
        el.style.left = `${Math.round(x - 80)}px`;
        el.style.top = `${Math.round(y - 8)}px`;
        labels.set(k - 1, [...(labels.get(k - 1) ?? []), el]);
        sheet.insertBefore(el, left);
      };
      for (const entry of SEAS) place(entry, true);
      for (const entry of PLACES) place(entry, false);
      // Bands lowest first so each one sits over the one below it; a band's labels follow it in the list.
      const n = topo.bands.length;
      for (const label of labels.get(-1) ?? []) add(label, 0, 'label', { host: -1 });
      for (const band of topo.bands) {
        const el = document.createElement('div');
        el.className = 'explode-band';
        el.style.cssText = `left:${band.x}px;top:${band.y}px;width:${band.w}px;height:${band.h}px`;
        el.append(svg(band.w, band.h, `<path d="${band.d}" fill="${shade(n > 1 ? band.index / (n - 1) : 0)}" fill-rule="evenodd" stroke="#ffffff26" stroke-width="1"/>`));
        sheet.insertBefore(el, left);
        add(el, band.index + 1, 'band', { index: band.index });
        for (const label of labels.get(band.index) ?? []) add(label, band.index + 1, 'label', { host: band.index });
      }
      // The panels: a backdrop behind each text group, then the text, the figures, the cards and the main action highest.
      const top = n + 1;
      // The section head's panel floats a step below the hero's, so tilted it never rises over the figures above it.
      add(heroGroup.firstElementChild, top, 'panel');
      add(headGroup.firstElementChild, top, 'panel', { drop: 24 });
      for (const el of [parts.eyebrow, parts.title, parts.sub]) add(el, top, 'text');
      add(head, top, 'text', { drop: 24 });
      for (const el of parts.proof) add(el, top, 'proof');
      add(parts.button, top, 'button');
      for (const el of cards) add(el, top, 'card');
      controller = mountExplode({ section, stage, canvas, sheet, pieces, grid: topo.grid, toggle, onReady: () => { section.dataset.state = 'ready'; }, onFail: fail });
      if (!controller) fail();
    }).catch(fail);
    return section;
  } catch (error) { fail(error); return null; }
}
