// WebGL2 renderer for the exploded home page. Each drawable element is a
// texture on a rounded slab: a top face that shows the element as the browser
// painted it, side walls below that face, and soft shadows from the slabs that
// float above. Light, shadows, walls and the edge rim all scale with the
// explode amount `e`, so at e = 0 with a head on camera every pixel is the
// element's own pixel: no tint, no shadow, no edge.
//
// World units are CSS px of the sheet: x right, y down, z up toward the viewer.
// An item is the rectangle O + u * ex + v * ey (u, v in 0..1), where (0, 0) is
// the element's top left and the texture's first row, so nothing is flipped.
// Items are drawn bottom to top in the order given. Nothing here depends on
// triangle winding, so a view projection that mirrors an axis is fine.

const MAX_CASTERS = 16, ARC = 8;   // shadow casters held in uniforms; segments per rounded corner
const WALL_VERTS = (4 * (ARC + 1) + 1) * 2;

const VS = `#version 300 es
layout(location = 0) in vec2 aPos;   // top face: a corner of the unit square
layout(location = 1) in vec3 aRim;   // walls: corner 0..3, outward angle, 0 at the top edge or 1 at the foot
uniform mat4 uVP;
uniform vec3 uO, uEx, uEy;
uniform vec2 uSize;
uniform float uRadius, uWall, uDepth;
out vec2 vLocal, vOut;
out vec3 vW, vN;
out float vDown;
void main() {
  vec3 X = normalize(uEx), Y = normalize(uEy), N = normalize(cross(uEx, uEy));
  vec2 p = aPos * uSize, d = vec2(0.0);
  if (uWall > 0.5) {
    // A point on the rounded rect's outline: its corner's centre plus the radius along the outward angle.
    float r = min(uRadius, 0.5 * min(uSize.x, uSize.y));
    int c = int(aRim.x + 0.5);
    d = vec2(cos(aRim.y), sin(aRim.y));
    p = vec2(c == 0 || c == 3 ? r : uSize.x - r, c < 2 ? r : uSize.y - r) + r * d;
  }
  vLocal = p; vOut = d; vDown = aRim.z;
  vN = uWall > 0.5 ? d.x * X + d.y * Y : N;
  vW = uO + p.x * X + p.y * Y - aRim.z * uDepth * N;
  gl_Position = uVP * vec4(vW, 1.0);
}`;

const FS = `#version 300 es
precision highp float;
in vec2 vLocal, vOut;
in vec3 vW, vN;
in float vDown;
uniform sampler2D uTex;
uniform vec3 uEx, uEy, uSun, uEye;
uniform vec2 uSize, uRes;
uniform float uRadius, uWall, uDepth, uAlpha, uLit, uSelf;
uniform vec4 uCast[${MAX_CASTERS}];    // casters on the sheet plane: x0 y0 x1 y1
uniform vec3 uCastK[${MAX_CASTERS}];   // their height, corner radius and item index
uniform int uCasts;
out vec4 o;

const vec3 AMB = vec3(0.036, 0.040, 0.050);   // a faint cool ambient that lifts the black so shadows read
const vec3 COOL = vec3(0.78, 0.87, 1.0);      // rim and sheen

float box(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

// Sun reaching P past the slabs above it: each caster's rounded rect slid along the sun down to P's
// height, its penumbra widening and its density thinning the higher it floats.
float sunVis(vec3 P) {
  vec2 d = uSun.xy / max(uSun.z, 0.2);
  float m = length(d);
  if (m > 0.7) d *= 0.7 / m;   // short, tidy shadows whatever the sun
  float vis = 1.0;
  for (int i = 0; i < ${MAX_CASTERS}; i++) {
    if (i >= uCasts) break;
    float dz = uCastK[i].x - P.z;
    if (dz < 0.5 || uCastK[i].z == uSelf) continue;
    vec4 r = uCast[i];
    float pen = 2.0 + 0.16 * dz;
    float sd = box(P.xy + d * dz - 0.5 * (r.xy + r.zw), 0.5 * (r.zw - r.xy), uCastK[i].y);
    vis *= 1.0 - (1.0 - smoothstep(-pen, pen, sd)) * 0.84 / (1.0 + 0.004 * dz);
  }
  return vis;
}

void main() {
  vec2 b = 0.5 * uSize;
  float r = min(uRadius, min(b.x, b.y));
  vec3 V = normalize(uEye - vW);
  float vis = uCasts > 0 ? sunVis(vW) : 1.0;
  vec3 col;
  float a;
  if (uWall > 0.5) {
    if (dot(vN, V) <= 0.0) discard;   // walls facing away sit behind the top face
    // The face's colour just inside its edge, darker, lit by the sun on its side and shaded toward the foot.
    vec4 t = textureLod(uTex, clamp((vLocal - 8.0 * vOut) / uSize, 0.0, 1.0), 3.0);
    a = t.a;
    if (a < 0.02) discard;
    float ndl = max(dot(vN, uSun), 0.0), h = vDown * uDepth, px = h / max(fwidth(h), 1e-4);
    vec3 base = t.rgb / a * (0.45 + 0.35 * ndl) * mix(1.0, 0.55, vDown);
    col = (base + AMB * (1.0 + 2.0 * ndl)) * (0.4 + 0.6 * vis);
    col += COOL * 0.22 * (0.35 + ndl) * (1.0 - smoothstep(0.0, 1.5, px));   // the top arris catches the light
    col *= a;
  } else {
    vec2 p = vLocal - b;
    float sd = box(p, b, r), aa = max(fwidth(sd), 1e-4);
    vec4 t = texture(uTex, vLocal / uSize, -0.35);
    // The CSS corner. At rest it sits a pixel outside the element's own edge so the browser's antialiasing stays.
    float cov = clamp(0.5 - (sd - 1.0 + uLit) / aa, 0.0, 1.0);
    a = t.a * cov;
    if (a < 0.002) discard;
    col = t.rgb * cov;
    if (uLit > 0.0) {
      // Shadows darken; the ambient lifts the black; a broad cool sheen; a rim on the edges facing the sun.
      vec3 X = normalize(uEx), Y = normalize(uEy), N = normalize(cross(uEx, uEy));
      vec2 q = abs(p) - b + r;
      vec2 n = sign(p) * (q.x > 0.0 && q.y > 0.0 ? normalize(q) : (q.x > q.y ? vec2(1.0, 0.0) : vec2(0.0, 1.0)));
      float rim = (1.0 - smoothstep(0.0, 1.5, -sd / aa)) * (0.10 + 0.50 * max(dot(n.x * X + n.y * Y, uSun), 0.0));
      float spec = 0.05 * pow(max(dot(N, normalize(uSun + V)), 0.0), 32.0);
      col = mix(col, col * (0.5 + 0.5 * vis) + a * (AMB * vis + COOL * (rim + spec * vis)), uLit);
    }
  }
  // A quiet vignette, and dither against banding in the soft shadows; both only once lit.
  vec2 v = gl_FragCoord.xy / uRes - 0.5;
  col *= 1.0 - 0.35 * dot(v, v) * uLit;
  col += (hash(gl_FragCoord.xy) - 0.5) / 255.0 * uLit * a;
  o = vec4(col, a) * uAlpha;
}`;

const smooth = (lo, hi, x) => { const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo))); return t * t * (3 - 2 * t); };

function link(gl) {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) || 'shader failed');
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || 'link failed');
  const u = {};
  for (let i = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i--;) {
    const { name } = gl.getActiveUniform(program, i);
    u[name.replace('[0]', '')] = gl.getUniformLocation(program, name);
  }
  return { program, u };
}

/**
 * A renderer drawing into `canvas`, or null when WebGL2, HTML-in-Canvas or a
 * shader is missing. Returns { generation, layer, upload, draw, dispose }.
 */
export function createRenderer(canvas) {
  let gl, linked;
  try {
    gl = canvas.getContext('webgl2', { alpha: false, antialias: true, depth: true, stencil: false, premultipliedAlpha: true, powerPreference: 'high-performance' });
    if (!gl) return null;
    linked = link(gl);
  } catch { return null; }
  const generation = typeof gl.texElementSubImage2D === 'function' ? 'current' : typeof gl.texElementImage2D === 'function' ? 'earlier' : null;
  if (!generation) return null;
  const { program, u } = linked;
  const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
  const maxAniso = aniso ? Math.min(16, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) : 0;
  gl.hint(gl.GENERATE_MIPMAP_HINT, gl.NICEST);

  // Two meshes: the unit square for top faces, and a ring around the rounded rect for walls
  // (each corner's arc from its first outward angle to its last, top and foot alternating).
  const buffers = [], arrays = [];
  const mesh = (location, size, values) => {
    const vao = gl.createVertexArray(), buffer = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(values), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, size, gl.FLOAT, false, 0, 0);
    buffers.push(buffer); arrays.push(vao);
    return vao;
  };
  const ring = [];
  for (let c = 0; c < 4; c++) for (let k = 0; k <= ARC; k++) { const angle = Math.PI * (1 + (c + k / ARC) / 2); ring.push(c, angle, 0, c, angle, 1); }
  ring.push(0, Math.PI, 0, 0, Math.PI, 1);
  const quad = mesh(0, 2, [0, 0, 1, 0, 0, 1, 1, 1]), walls = mesh(1, 3, ring);
  gl.bindVertexArray(null);

  const layers = new Set();
  function texture() {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, maxAniso);
    return tex;
  }
  /** One element's picture. Not drawn until its first upload succeeds. */
  function layer() {
    const L = { ready: false, w: 0, h: 0, tex: null };
    layers.add(L);
    return L;
  }
  /**
   * Copies `el` (a drawable child of the canvas) into the layer at w x h device
   * px. Throws when the browser has no snapshot yet; the caller retries at the
   * next paint and the layer keeps its last picture meanwhile.
   */
  function upload(L, el, w, h) {
    w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    if (generation === 'current') {
      // A new size gets a new texture, swapped in only once it is filled.
      const fresh = w !== L.w || h !== L.h || !L.tex;
      const tex = fresh ? texture() : L.tex;
      if (fresh) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      else gl.bindTexture(gl.TEXTURE_2D, tex);
      try { gl.texElementSubImage2D(gl.TEXTURE_2D, 0, 0, 0, el, { width: w, height: h }); }
      catch (error) { if (fresh) gl.deleteTexture(tex); throw error; }
      if (fresh) { gl.deleteTexture(L.tex); L.tex = tex; L.w = w; L.h = h; }
    } else {
      // The earlier API sizes the texture itself, from the element's own size.
      if (!L.tex) L.tex = texture();
      gl.bindTexture(gl.TEXTURE_2D, L.tex);
      try { gl.texElementImage2D(gl.TEXTURE_2D, gl.RGBA8, el); }
      catch { gl.texElementImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, el); }
      L.w = w; L.h = h;
    }
    gl.generateMipmap(gl.TEXTURE_2D);
    L.ready = true;
  }

  const castRect = new Float32Array(MAX_CASTERS * 4), castK = new Float32Array(MAX_CASTERS * 3);
  /** One frame into the canvas's drawing buffer. `scene` holds vp, eye, sun, e, background and items ({ layer, O, ex, ey, thick, radius, alpha, shadow }). */
  function draw(scene) {
    if (gl.isContextLost()) return;
    const { items = [], e = 0 } = scene, bg = scene.background || [0, 0, 0];
    // Light comes in as the layers part; walls grow a little faster so the slabs read early.
    const lit = smooth(0, 0.7, e), lift = smooth(0, 0.3, e);
    const width = gl.drawingBufferWidth, height = gl.drawingBufferHeight;
    gl.viewport(0, 0, width, height);
    gl.clearColor(bg[0], bg[1], bg[2], 1);
    gl.clearDepth(1);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);   // premultiplied, like the page
    gl.useProgram(program);
    gl.uniformMatrix4fv(u.uVP, false, scene.vp);
    gl.uniform3fv(u.uSun, scene.sun);
    gl.uniform3fv(u.uEye, scene.eye);
    gl.uniform2f(u.uRes, width, height);
    gl.uniform1f(u.uLit, lit);
    // The highest casters, as rects on the sheet plane with their height; none at rest.
    let n = 0;
    for (let i = items.length - 1; lit > 0 && i >= 0 && n < MAX_CASTERS; i--) {
      const it = items[i];
      if (!it.shadow || !it.layer?.ready) continue;
      const [x, y, z] = it.O, x1 = x + it.ex[0] + it.ey[0], y1 = y + it.ex[1] + it.ey[1];
      castRect[n * 4] = Math.min(x, x1); castRect[n * 4 + 1] = Math.min(y, y1);
      castRect[n * 4 + 2] = Math.max(x, x1); castRect[n * 4 + 3] = Math.max(y, y1);
      castK[n * 3] = z; castK[n * 3 + 1] = it.radius || 0; castK[n * 3 + 2] = i;
      n++;
    }
    gl.uniform4fv(u.uCast, castRect);
    gl.uniform3fv(u.uCastK, castK);
    gl.uniform1i(u.uCasts, n);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(u.uTex, 0);
    items.forEach((it, i) => {
      const { ex, ey } = it, w = Math.hypot(ex[0], ex[1], ex[2]), h = Math.hypot(ey[0], ey[1], ey[2]);
      if (!it.layer?.ready || it.alpha === 0 || !w || !h) return;
      gl.bindTexture(gl.TEXTURE_2D, it.layer.tex);
      gl.uniform3fv(u.uO, it.O);
      gl.uniform3fv(u.uEx, ex);
      gl.uniform3fv(u.uEy, ey);
      gl.uniform2f(u.uSize, w, h);
      gl.uniform1f(u.uRadius, it.radius || 0);
      gl.uniform1f(u.uAlpha, it.alpha ?? 1);
      gl.uniform1f(u.uSelf, i);
      gl.polygonOffset(0, -2 * i);   // a later item wins over a coplanar earlier one: no z-fighting
      const depth = (it.thick || 0) * lift;
      if (depth > 0.05) {
        gl.uniform1f(u.uWall, 1);
        gl.uniform1f(u.uDepth, depth);
        gl.bindVertexArray(walls);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, WALL_VERTS);
      }
      gl.uniform1f(u.uWall, 0);
      gl.uniform1f(u.uDepth, 0);
      gl.bindVertexArray(quad);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    });
    gl.bindVertexArray(null);
  }

  function dispose() {
    for (const L of layers) { gl.deleteTexture(L.tex); L.tex = null; L.ready = false; }
    layers.clear();
    for (const vao of arrays) gl.deleteVertexArray(vao);
    for (const buffer of buffers) gl.deleteBuffer(buffer);
    gl.deleteProgram(program);
  }

  return { generation, layer, upload, draw, dispose };
}
