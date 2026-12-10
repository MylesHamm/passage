// The top of the home page, drawn into one canvas (HTML-in-Canvas) and pulled
// apart in 3D as the reader scrolls. The existing nodes are moved, never
// cloned, because home.mjs fills them by id; anything that goes wrong puts
// every node back where it was, so the page is then the ordinary page. The
// renderer loads only where the feature exists, so other browsers fetch none of it.
import { explodeSupport } from './support.mjs';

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
    section.innerHTML = '<div class="explode-stage"><canvas class="explode-canvas" content="drawable" layoutsubtree tabindex="-1"><div class="explode-sheet"><div class="explode-page" drawable></div><div class="explode-left"></div><div class="explode-right"></div></div></canvas>'
      + '<div class="explode-bar"><button type="button" class="chip explode-toggle">Take it apart</button><span class="explode-hint">Drag to turn. Scroll to pull apart.</span></div></div>';
    const stage = section.querySelector('.explode-stage'), canvas = section.querySelector('canvas'), sheet = section.querySelector('.explode-sheet');
    const [page, left, right] = sheet.children, toggle = section.querySelector('.explode-toggle');

    hero.before(section);
    // The hero's content, the section head and the cards move in; the emptied sections leave the flow.
    for (const node of [heroBody, head, bento]) undo.push([cut(node), node]);
    undo.push([cut(hero), hero], [cut(why), why]);
    left.append(heroBody, head);
    right.append(bento);
    for (const node of [heroBody, head, bento]) stash(node);

    // Bottom to top: the page, the hero column on one plane so its lines never slide over each other, then the cards.
    const pieces = [{ el: page, depth: 0, kind: 'page' }];
    const add = (el, depth, kind) => { el.setAttribute('drawable', ''); marked.push(el); pieces.push({ el, depth, kind }); };
    for (const el of [parts.eyebrow, parts.title, parts.sub, head]) add(el, 1, 'text');
    for (const el of parts.proof) add(el, 1, 'proof');
    add(parts.button, 1, 'button');
    for (const el of cards) add(el, 3, 'card');

    // Until the first frame the canvas shows nothing, never a flash of the ordinary layout.
    import('./scene.mjs').then(({ mountExplode }) => {
      if (done) return;
      controller = mountExplode({ section, stage, canvas, sheet, pieces, toggle, onReady: () => { section.dataset.state = 'ready'; }, onFail: fail });
      if (!controller) fail();
    }).catch(fail);
    return section;
  } catch (error) { fail(error); return null; }
}
