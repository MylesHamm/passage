// Can this browser draw the home page into a canvas? HTML-in-Canvas has two
// generations: the current one (<canvas content="drawable">,
// texElementSubImage2D, updateElementGeometry; Chrome and Edge 157 and later)
// and an earlier one (<canvas layoutsubtree>, texElementImage2D; older builds
// with the feature switched on). Support is decided by probing for the feature,
// never by browser name. Everything else keeps the ordinary page.

/** The features present, or null when this browser cannot draw HTML into a WebGL canvas. */
export function canvasFeatures(win = globalThis) {
  try {
    const canvasProto = win.HTMLCanvasElement?.prototype, glProto = win.WebGL2RenderingContext?.prototype;
    if (!canvasProto || !glProto || !win.document) return null;
    const probe = win.document.createElement('canvas');
    probe.setAttribute('content', 'drawable');
    const current = probe.content === 'drawable' && 'texElementSubImage2D' in glProto && 'requestPaint' in canvasProto;
    const earlier = 'layoutSubtree' in canvasProto && 'texElementImage2D' in glProto;
    if (!current && !earlier) return null;
    return { generation: current ? 'current' : 'earlier', geometry: 'updateElementGeometry' in canvasProto, paint: 'requestPaint' in canvasProto || 'onpaint' in canvasProto };
  } catch { return null; }
}

/**
 * Whether to show the exploded home page: the feature is present, the screen
 * is a computer's (wide, with a fine pointer), motion is welcome, and the
 * address does not ask for the flat page with ?flat.
 */
export function explodeSupport(win = globalThis) {
  try {
    if (/[?&]flat\b/.test(win.location?.search || '')) return null;
    const media = query => Boolean(win.matchMedia?.(query).matches);
    if (media('(prefers-reduced-motion: reduce)') || !media('(pointer: fine)') || !media('(min-width: 1024px)') || !media('(min-height: 640px)')) return null;
    return canvasFeatures(win);
  } catch { return null; }
}
