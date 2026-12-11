/**
 * Page-curl renderer. The turning page is a dense grid mesh deformed in the vertex shader by
 * wrapping it around a cylinder (radius R) whose axis is the fold line. Points past the fold
 * roll over the cylinder and lie flat, face down, on top of the page: the classic
 * Play Books / iBooks curl. Lighting, the back-of-page tint and both cast shadows are computed
 * per fragment from the same fold parameters, so the whole effect is a couple of draw calls.
 */

export interface Fold {
  /** Unit vector pointing from the fold line toward the lifted edge. */
  nx: number;
  ny: number;
  /** Fold line offset: points with dot(p, n) > c are curled. */
  c: number;
  /** Cylinder radius in CSS px. */
  r: number;
}

/** A page lying flat in the screen strip [x0, x1). */
export interface FlatPage {
  tex: WebGLTexture | null;
  x0: number;
  x1: number;
  /** Darken it beyond the curl's crest (it is being revealed by the turn). */
  shadow: boolean;
}

/** The page being turned, covering the screen strip [x0, x1). */
export interface Sheet {
  front: WebGLTexture | null;
  /** What is printed on the reverse (the facing page in a spread); null is plain paper. */
  back: WebGLTexture | null;
  x0: number;
  x1: number;
}

export interface Frame {
  flats: FlatPage[];
  /** Null draws the flat pages alone. */
  sheet: Sheet | null;
  fold: Fold | null;
  paper: [number, number, number];
  back: [number, number, number];
  dark: boolean;
  /** Two-page spread: shade the gutter at the centre. */
  spine: boolean;
}

/** Gutter shading for spreads: a soft fold shadow either side of the centre line. */
const GLSL_SPINE = `
float spineShade(float x, float w, float on) {
  float d = abs(x - w * 0.5);
  return 1.0 - on * (0.16 * exp(-d / 10.0) + 0.07 * exp(-d / 70.0));
}`;

const VS_FLAT = `#version 300 es
in vec2 aPos;
uniform vec2 uSize;
uniform vec2 uRect;   // x0, width of the strip
out vec2 vUV;
void main() {
  vUV = aPos;
  vec2 p = vec2(uRect.x + aPos.x * uRect.y, aPos.y * uSize.y);
  gl_Position = vec4(p.x / uSize.x * 2.0 - 1.0, 1.0 - p.y / uSize.y * 2.0, 0.999, 1.0);
}`;

const FS_FLAT = `#version 300 es
precision highp float;
in vec2 vUV;
uniform sampler2D uTex;
uniform vec2 uSize;
uniform vec2 uN;
uniform float uC;
uniform float uR;
uniform vec2 uRect;
uniform float uShadow;   // 0 = no curl in progress
uniform float uDark;
uniform float uSpine;
out vec4 o;
${GLSL_SPINE}
void main() {
  vec3 col = texture(uTex, vUV).rgb;
  vec2 p = vec2(uRect.x + vUV.x * uRect.y, vUV.y * uSize.y);
  col *= spineShade(p.x, uSize.x, uSpine);
  if (uShadow > 0.0) {
    float s = dot(p, uN) - uC;
    // The cylinder's crest projects to s' = R. The revealed page is in shadow just beyond it.
    float d = s - uR;
    float w = 18.0 + uR * 1.6;
    float sh = d > 0.0 ? exp(-d / w) : 1.0;
    float strength = mix(0.38, 0.6, uDark) * uShadow;
    col *= 1.0 - sh * strength;
  }
  o = vec4(col, 1.0);
}`;

const VS_CURL = `#version 300 es
in vec2 aPos;
uniform vec2 uSize;
uniform vec2 uRect;
uniform vec2 uN;
uniform float uC;
uniform float uR;
out vec2 vUV;
out float vS;
const float PI = 3.14159265;
void main() {
  vec2 p = vec2(uRect.x + aPos.x * uRect.y, aPos.y * uSize.y);
  float s = dot(p, uN) - uC;
  float sp = s;
  float z = 0.0;
  if (s > 0.0) {
    if (s < PI * uR) {
      float th = s / uR;
      sp = uR * sin(th);
      z = uR * (1.0 - cos(th));
    } else {
      sp = -(s - PI * uR);
      z = 2.0 * uR;
    }
  }
  vec2 q = p + (sp - s) * uN;
  // Mild perspective so the lifted paper reads as 3D.
  float F = max(uSize.x, uSize.y) * 2.2;
  vec2 ctr = uSize * 0.5;
  q = ctr + (q - ctr) * (F / (F - z));
  vUV = aPos;
  vS = s;
  gl_Position = vec4(q.x / uSize.x * 2.0 - 1.0, 1.0 - q.y / uSize.y * 2.0, -z / (2.0 * uR + 1.0) * 0.9, 1.0);
}`;

const FS_CURL = `#version 300 es
precision highp float;
in vec2 vUV;
in float vS;
uniform sampler2D uTex;
uniform sampler2D uBackTex;
uniform float uHasBack;
uniform vec2 uSize;
uniform vec2 uRect;
uniform vec3 uBack;
uniform float uR;
uniform float uDark;
uniform float uSpine;
out vec4 o;
const float PI = 3.14159265;
${GLSL_SPINE}
void main() {
  vec3 tex = texture(uTex, vUV).rgb;
  // The flat part has not moved, so it keeps the gutter shading of the page it lies on.
  if (vS <= 0.0) { o = vec4(tex * spineShade(uRect.x + vUV.x * uRect.y, uSize.x, uSpine), 1.0); return; }
  // s is linear across the mesh, so the roll angle and normal can be rebuilt exactly per
  // fragment. Interpolating per-vertex normals instead leaves zigzag facets along the roll.
  float th = min(vS / uR, PI);
  bool back = th > PI * 0.5;
  // Normal of the printed side in (along n, z); the reverse side faces the other way.
  vec3 N = vec3(-sin(th), 0.0, cos(th));
  if (back) N = -N;
  vec3 L = normalize(vec3(-0.45, 0.0, 1.0));     // light leans toward the spine
  float diff = clamp(dot(N, L), 0.0, 1.0);
  float shade = mix(0.7, 1.0, diff);
  // Soft highlight running along the crest of the roll.
  float spec = pow(clamp(dot(reflect(-L, N), vec3(0, 0, 1)), 0.0, 1.0), 18.0) * mix(0.14, 0.05, uDark);
  // Reverse side: the facing page (mirrored, as the sheet has flipped over), or paper tone
  // with a faint ghost of the printed side showing through.
  vec3 base = tex;
  if (back) base = uHasBack > 0.5 ? texture(uBackTex, vec2(1.0 - vUV.x, vUV.y)).rgb : mix(uBack, tex, 0.04);
  o = vec4(base * shade + spec, 1.0);
}`;

/**
 * Soft shadow under the folded-over flap. The same deformation is applied, but the mesh's
 * border vertices are pushed outward first so the flap gains a feathered halo. The halo is
 * drawn just behind the flap, so only the part outside its outline shows.
 */
const VS_SHADOW = `#version 300 es
in vec2 aPos;
uniform vec2 uSize;
uniform vec2 uRect;
uniform vec2 uN;
uniform float uC;
uniform float uR;
uniform float uExt;
out vec2 vP;
out float vS;
const float PI = 3.14159265;
void main() {
  vec2 p = vec2(uRect.x + aPos.x * uRect.y, aPos.y * uSize.y);
  p.x += aPos.x < 0.001 ? -uExt : (aPos.x > 0.999 ? uExt : 0.0);
  p.y += aPos.y < 0.001 ? -uExt : (aPos.y > 0.999 ? uExt : 0.0);
  float s = dot(p, uN) - uC;
  float sp = s, z = 0.0;
  if (s > 0.0) {
    if (s < PI * uR) { float th = s / uR; sp = uR * sin(th); z = uR * (1.0 - cos(th)); }
    else { sp = -(s - PI * uR); z = 2.0 * uR; }
  }
  vec2 q = p + (sp - s) * uN;
  float F = max(uSize.x, uSize.y) * 2.2;
  vec2 ctr = uSize * 0.5;
  q = ctr + (q - ctr) * (F / (F - z * 0.6));   // shadow sits lower than the flap
  vP = p;
  vS = s;
  gl_Position = vec4(q.x / uSize.x * 2.0 - 1.0, 1.0 - q.y / uSize.y * 2.0, -z / (2.0 * uR + 1.0) * 0.9 + 0.003, 1.0);
}`;

const FS_SHADOW = `#version 300 es
precision highp float;
in vec2 vP;
in float vS;
uniform vec2 uSize;
uniform vec2 uRect;
uniform float uR;
uniform float uExt;
uniform float uStrength;
out vec4 o;
const float PI = 3.14159265;
void main() {
  if (vS < PI * uR * 0.75) discard;
  vec2 lo = vec2(uRect.x, 0.0), hi = vec2(uRect.x + uRect.y, uSize.y);
  vec2 out2 = max(max(lo - vP, vP - hi), 0.0);
  float d = length(out2) / uExt;          // 0 at the page outline, 1 at the halo's edge
  float a = (1.0 - smoothstep(0.0, 1.0, d));
  a *= smoothstep(PI * uR * 0.75, PI * uR * 1.2, vS);
  o = vec4(0.0, 0.0, 0.0, a * a * uStrength);
}`;

export class CurlRenderer {
  readonly gl: WebGL2RenderingContext;
  private flat: Program;
  private curl: Program;
  private shadow: Program;
  private quad: WebGLBuffer;
  private grid: { vbo: WebGLBuffer; ibo: WebGLBuffer; count: number };
  width = 1;
  height = 1;

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, premultipliedAlpha: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error('WebGL2 is required');
    this.gl = gl;
    this.flat = new Program(gl, VS_FLAT, FS_FLAT);
    this.curl = new Program(gl, VS_CURL, FS_CURL);
    this.shadow = new Program(gl, VS_SHADOW, FS_SHADOW);
    this.quad = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    this.grid = makeGrid(gl, 96, 160);
  }

  resize(cssW: number, cssH: number, dpr: number) {
    this.width = cssW;
    this.height = cssH;
    const w = Math.round(cssW * dpr), h = Math.round(cssH * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.gl.viewport(0, 0, w, h);
  }

  createTexture(): WebGLTexture {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    return t;
  }

  upload(tex: WebGLTexture, source: TexImageSource) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }

  render(f: Frame) {
    const gl = this.gl;
    gl.clearColor(f.paper[0], f.paper[1], f.paper[2], 1);
    gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const fold = f.sheet ? f.fold : null;
    const n = fold ? [fold.nx, fold.ny] : [1, 0];
    const c = fold ? fold.c : 1e6;
    const r = fold ? Math.max(1, fold.r) : 1;
    const spine = f.spine ? 1 : 0;

    const p = this.flat;
    gl.useProgram(p.prog);
    gl.disable(gl.DEPTH_TEST);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(p.u('uTex'), 0);
    gl.uniform2f(p.u('uSize'), this.width, this.height);
    gl.uniform2f(p.u('uN'), n[0], n[1]);
    gl.uniform1f(p.u('uC'), c);
    gl.uniform1f(p.u('uR'), r);
    gl.uniform1f(p.u('uDark'), f.dark ? 1 : 0);
    gl.uniform1f(p.u('uSpine'), spine);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    const loc = p.a('aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    for (const page of f.flats) {
      if (!page.tex) continue;
      gl.bindTexture(gl.TEXTURE_2D, page.tex);
      gl.uniform2f(p.u('uRect'), page.x0, page.x1 - page.x0);
      gl.uniform1f(p.u('uShadow'), fold && page.shadow ? 1 : 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    const sheet = f.sheet;
    if (sheet?.front) {
      const p = this.curl;
      gl.useProgram(p.prog);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, sheet.back ?? sheet.front);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, sheet.front);
      gl.uniform1i(p.u('uTex'), 0);
      gl.uniform1i(p.u('uBackTex'), 1);
      gl.uniform1f(p.u('uHasBack'), sheet.back ? 1 : 0);
      gl.uniform2f(p.u('uSize'), this.width, this.height);
      gl.uniform2f(p.u('uRect'), sheet.x0, sheet.x1 - sheet.x0);
      gl.uniform2f(p.u('uN'), n[0], n[1]);
      gl.uniform1f(p.u('uC'), c);
      gl.uniform1f(p.u('uR'), r);
      gl.uniform3f(p.u('uBack'), f.back[0], f.back[1], f.back[2]);
      gl.uniform1f(p.u('uDark'), f.dark ? 1 : 0);
      gl.uniform1f(p.u('uSpine'), spine);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.grid.vbo);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.grid.ibo);
      const loc = p.a('aPos');
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      gl.drawElements(gl.TRIANGLES, this.grid.count, gl.UNSIGNED_INT, 0);

      if (fold) {
        const sp = this.shadow;
        gl.useProgram(sp.prog);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(false);
        gl.uniform2f(sp.u('uSize'), this.width, this.height);
        gl.uniform2f(sp.u('uRect'), sheet.x0, sheet.x1 - sheet.x0);
        gl.uniform2f(sp.u('uN'), n[0], n[1]);
        gl.uniform1f(sp.u('uC'), c);
        gl.uniform1f(sp.u('uR'), r);
        gl.uniform1f(sp.u('uExt'), 12 + r * 0.45);
        gl.uniform1f(sp.u('uStrength'), f.dark ? 0.55 : 0.3);
        const sl = sp.a('aPos');
        gl.enableVertexAttribArray(sl);
        gl.vertexAttribPointer(sl, 2, gl.FLOAT, false, 0, 0);
        gl.drawElements(gl.TRIANGLES, this.grid.count, gl.UNSIGNED_INT, 0);
        gl.depthMask(true);
        gl.disable(gl.BLEND);
      }
    }
  }
}

/**
 * Solve for the fold that carries the grabbed point `g` exactly under the finger `f`.
 * Distance travelled by a point at depth s past the fold is h(s) = s - R sin(s/R) while it is
 * on the cylinder and 2s - πR once it lies flat on the back; h is monotonic, so bisect.
 */
export function foldFromDrag(gx: number, gy: number, fx: number, fy: number, radius: number): Fold | null {
  const dx = gx - fx, dy = gy - fy;
  const D = Math.hypot(dx, dy);
  if (D < 0.5) return null;
  const nx = dx / D, ny = dy / D;
  const R = radius;
  let s: number;
  if (D >= Math.PI * R) s = (D + Math.PI * R) / 2;
  else {
    let lo = 0, hi = Math.PI * R;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (mid - R * Math.sin(mid / R) < D) lo = mid; else hi = mid;
    }
    s = (lo + hi) / 2;
  }
  return { nx, ny, c: gx * nx + gy * ny - s, r: R };
}

class Program {
  prog: WebGLProgram;
  private uniforms = new Map<string, WebGLUniformLocation | null>();
  constructor(private gl: WebGL2RenderingContext, vs: string, fs: string) {
    const p = gl.createProgram()!;
    gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link failed');
    this.prog = p;
  }
  u(name: string) {
    if (!this.uniforms.has(name)) this.uniforms.set(name, this.gl.getUniformLocation(this.prog, name));
    return this.uniforms.get(name)!;
  }
  a(name: string) { return this.gl.getAttribLocation(this.prog, name); }
}

function compile(gl: WebGL2RenderingContext, type: number, src: string) {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'compile failed');
  return s;
}

function makeGrid(gl: WebGL2RenderingContext, cols: number, rows: number) {
  const verts = new Float32Array((cols + 1) * (rows + 1) * 2);
  let k = 0;
  for (let y = 0; y <= rows; y++) for (let x = 0; x <= cols; x++) { verts[k++] = x / cols; verts[k++] = y / rows; }
  const idx = new Uint32Array(cols * rows * 6);
  k = 0;
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const i = y * (cols + 1) + x;
    idx[k++] = i; idx[k++] = i + 1; idx[k++] = i + cols + 1;
    idx[k++] = i + 1; idx[k++] = i + cols + 2; idx[k++] = i + cols + 1;
  }
  const vbo = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
  const ibo = gl.createBuffer()!;
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
  return { vbo, ibo, count: idx.length };
}
