import type { View } from "./geometry";
import type { GraphModel } from "./model";
import { DOT_DIMMING, DOT_LEVELS, LEVELS, LINE_DIMMING, edgeFade, type Dimming, type GraphTheme, type Mark, type Rgb } from "./paint";
import { ACCENT, DOT_SIZE, LOOK_SIZE, Lines, POINT_SIZE, TONES, glowLight, zoomSize, type Dots, type Parts } from "./parts";
import type { GraphScene } from "./scene";

/**
 * The lines and points of a large Vault, drawn by the graphics card (WebGL2) on a canvas of their
 * own under the one that holds the names.
 *
 * Their places are handed over once, in the Vault's own space, and again only when something moves
 * or lights up. A frame of an orbit sends the angle of view and the few containers, and the card
 * bends and turns every line by itself. What is drawn, how bright and in which order is decided in
 * `parts.ts` and `paint.ts`, and has to match what `GraphPainter` draws without this.
 */

/** Past either of these the 2D canvas can't keep up on a slow computer (a fast one manages three times
 *  as many). Below them it is as good, starts sooner and needs no graphics memory. */
const MANY_POINTS = 400;
const MANY_LINES = 800;
export const isLarge = (model: GraphModel) =>
  model.nodes.length > MANY_POINTS || model.edges.length > MANY_LINES;

/** Renderers that draw on the processor. Windows calls its own "Microsoft Basic Render Driver". */
const SOFTWARE = /swiftshader|llvmpipe|softpipe|software|basic render/i;

/** How long a driver may take over the shaders before it is given up on. */
const PATIENCE_MS = 60_000;

/** Numbers per mark: x, y, radius, brightness, accent, glow, hollow, ringed. */
const MARK_SIZE = 8;
/** Every TONES entry as two stretches of a line. A missing one is empty: it starts past the end. */
const STRETCHES = TONES.flatMap(([a = [2, 2], b = [2, 2]]) => [...a, ...b]);

const float = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : String(v));
const dimmed = ([level, gain, least]: Dimming, depth: string) =>
  `clamp(${float(level)} + ${float(gain)} * ${depth}, ${float(least)}, 1.0)`;

/** The same steps of brightness as on the 2D canvas. */
const stepped = (alpha: string, levels: number) => `floor(${alpha} * ${float(levels)} + 0.5) / ${float(levels)}`;

const HEAD = `#version 300 es
precision highp float;
precision highp int;
`;

/** Shared by every vertex shader: the same projection as `project` in geometry.ts, in pixels. */
const VIEW = `${HEAD}
uniform vec4 u_turn;   // cos yaw, sin yaw, cos pitch, sin pitch
uniform vec3 u_place;  // pixels per world unit, then the centre of the view
uniform vec3 u_canvas; // width and height in screen pixels, screen pixels per CSS pixel

vec3 seen(vec3 p) {
  float across = p.x * u_turn.x + p.z * u_turn.y;
  float near = p.z * u_turn.x - p.x * u_turn.y;
  return vec3(
    (u_place.y + across * u_place.x) * u_canvas.z,
    (u_place.z - (p.y * u_turn.z - near * u_turn.w) * u_place.x) * u_canvas.z,
    near * u_turn.z + p.y * u_turn.w
  );
}
vec4 onScreen(vec2 p) {
  return vec4(p.x / u_canvas.x * 2.0 - 1.0, 1.0 - p.y / u_canvas.y * 2.0, 0.0, 1.0);
}
/** The corners of a rectangle, as a strip of two triangles. */
vec2 corner() {
  return vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;
}
`;

const LINE = `
layout(location = 0) in vec3 a_start;
layout(location = 1) in vec3 a_first;
layout(location = 2) in vec3 a_second;
layout(location = 3) in vec3 a_end;
layout(location = 4) in vec4 a_look;

vec2 along(vec2 a, vec2 b, vec2 c, vec2 d, float t) {
  float s = 1.0 - t;
  return s * s * s * a + 3.0 * s * s * t * b + 3.0 * s * t * t * c + t * t * t * d;
}
vec2 heading(vec2 a, vec2 b, vec2 c, vec2 d, float t) {
  float s = 1.0 - t;
  vec2 way = s * s * (b - a) + 2.0 * s * t * (c - b) + t * t * (d - c);
  if (dot(way, way) < 1e-6) way = d - a;
  return dot(way, way) < 1e-6 ? vec2(1.0, 0.0) : normalize(way);
}
`;

const PROGRAMS = {
  /** A line is a ribbon of `u_steps` pieces along its curve, a pixel wider than the line itself. */
  line: [
    `${VIEW}${LINE}
uniform float u_steps;
uniform float u_light;
uniform bool u_deep;
uniform vec3 u_ink;
uniform vec3 u_accent;
uniform vec4 u_stretches[${TONES.length}];
out float v_off;
out float v_t;
flat out vec3 v_look;
flat out vec4 v_parts;
flat out vec3 v_colour;

void main() {
  vec3 start = seen(a_start);
  vec3 end = seen(a_end);
  vec2 first = seen(a_first).xy;
  vec2 second = seen(a_second).xy;
  float t = float(gl_VertexID >> 1) / u_steps;
  vec2 way = heading(start.xy, first, second, end.xy, t);
  float half_ = a_look.z * u_canvas.z / 2.0;
  v_off = (float(gl_VertexID & 1) * 2.0 - 1.0) * (half_ + 1.0);
  v_t = t;
  float near = u_deep ? ${dimmed(LINE_DIMMING, "((start.z + end.z) / 2.0)")} : 1.0;
  vec2 light = min(a_look.xy * near, 1.0);
  // A glow is too faint for the steps. It is multiplied down to almost nothing instead.
  v_look = vec3(u_light < 1.0 ? light * u_light : ${stepped("light", LEVELS)}, half_);
  int tone = int(a_look.w);
  v_parts = u_stretches[tone % ${ACCENT}];
  v_colour = tone >= ${ACCENT} ? u_accent : u_ink;
  gl_Position = onScreen(along(start.xy, first, second, end.xy, t) + vec2(-way.y, way.x) * v_off);
}`,
    `${HEAD}
in float v_off;
in float v_t;
flat in vec3 v_look;
flat in vec4 v_parts;
flat in vec3 v_colour;
out vec4 o_colour;

void main() {
  // How much of this pixel the line covers. One thinner than a pixel is fainter, not narrower.
  float cover = clamp(v_look.z + 0.5 - abs(v_off), 0.0, min(1.0, v_look.z * 2.0));
  float part = cover * v_look.y;
  float clear = 1.0 - cover * v_look.x;
  if (v_t > v_parts.x - 0.001 && v_t < v_parts.y + 0.001) clear *= 1.0 - part;
  if (v_t > v_parts.z - 0.001 && v_t < v_parts.w + 0.001) clear *= 1.0 - part;
  o_colour = vec4(v_colour, 1.0) * (1.0 - clear);
}`,
  ],
  /** The arrow of a Relationship. `a_look` is its brightness, then how far along the line it is. */
  arrow: [
    `${VIEW}${LINE}
out vec2 v_at;
flat out float v_alpha;

void main() {
  vec2 a = seen(a_start).xy;
  vec2 b = seen(a_first).xy;
  vec2 c = seen(a_second).xy;
  vec2 d = seen(a_end).xy;
  vec2 way = heading(a, b, c, d, a_look.y);
  v_at = vec2(0.75, 0.0) + corner() * vec2(5.5, 5.0);
  v_alpha = a_look.x;
  vec2 at = v_at * u_canvas.z;
  gl_Position = onScreen(along(a, b, c, d, a_look.y) + way * at.x + vec2(-way.y, way.x) * at.y);
}`,
    `${HEAD}
uniform vec3 u_accent;
uniform float u_ratio;
in vec2 v_at;
flat in float v_alpha;
out vec4 o_colour;

void main() {
  // The same four corners as in paint.ts, folded along the middle: under the edge from the tip to
  // the barb, and in front of the edge from the barb to the notch.
  vec2 p = vec2(v_at.x, abs(v_at.y));
  float under = dot(p - vec2(5.0, 0.0), normalize(vec2(3.6, 8.5)));
  float front = dot(p - vec2(-2.0, 0.0), normalize(vec2(-3.6, -1.5)));
  float cover = clamp(0.5 - max(under, front) * u_ratio, 0.0, 1.0);
  o_colour = vec4(u_accent, 1.0) * cover * v_alpha;
}`,
  ],
  dot: [
    `${VIEW}
layout(location = 0) in vec4 a_point; // place and size
layout(location = 1) in vec2 a_look;  // how visible, how lit
uniform float u_zoom;
out vec2 v_at;
flat out float v_r;
flat out float v_alpha;

void main() {
  vec3 at = seen(a_point.xyz);
  v_r = a_point.w * u_zoom * (0.9 + 0.12 * clamp(at.z, -1.0, 1.0)) * u_canvas.z;
  float light = a_look.x * mix(${dimmed(DOT_DIMMING, "at.z")} * 0.86, 1.0, a_look.y);
  v_alpha = ${stepped("light", DOT_LEVELS)};
  v_at = corner() * (v_r + 1.0);
  gl_Position = onScreen(at.xy + v_at);
}`,
    `${HEAD}
in vec2 v_at;
flat in float v_r;
flat in float v_alpha;
out vec4 o_colour;

void main() {
  o_colour = vec4(clamp(v_r + 0.5 - length(v_at), 0.0, 1.0) * v_alpha);
}`,
  ],
  mark: [
    `${VIEW}
layout(location = 0) in vec4 a_mark; // place, radius, brightness
layout(location = 1) in vec4 a_kind; // accent, glow, hollow, ringed
out vec2 v_at;
flat out vec4 v_mark;
flat out vec4 v_kind;

void main() {
  float reach = (a_kind.y > 0.0 ? max(a_mark.z * 4.2, a_mark.z + 4.0) : a_mark.z + 4.0) + 1.0;
  v_at = corner() * reach;
  v_mark = a_mark;
  v_kind = a_kind;
  gl_Position = onScreen((a_mark.xy + v_at) * u_canvas.z);
}`,
    `${HEAD}
uniform vec3 u_ink;
uniform vec3 u_accent;
uniform vec3 u_ground;
uniform float u_ratio;
in vec2 v_at;
flat in vec4 v_mark;
flat in vec4 v_kind;
out vec4 o_colour;

vec4 result = vec4(0.0);
void over(vec3 colour, float alpha) {
  alpha *= v_mark.w;
  result = vec4(colour, 1.0) * alpha + result * (1.0 - alpha);
}
float disc(float r) {
  return clamp((r - length(v_at)) * u_ratio + 0.5, 0.0, 1.0);
}
float ring(float r, float width) {
  float half_ = width * u_ratio / 2.0;
  return clamp(half_ + 0.5 - abs(length(v_at) - r) * u_ratio, 0.0, min(1.0, half_ * 2.0));
}

void main() {
  float r = v_mark.z;
  vec3 colour = v_kind.x > 0.5 ? u_accent : u_ink;
  if (v_kind.y > 0.0) {
    float fall = clamp((length(v_at) - r * 0.6) / (r * 3.6), 0.0, 1.0);
    over(colour, v_kind.y * (1.0 - fall) * disc(r * 4.2));
  }
  // Solid discs hide the lines that end in them.
  over(u_ground, disc(r + 1.2));
  if (v_kind.z > 0.5) over(colour, 0.9 * ring(r, 1.2));
  else {
    over(colour, disc(r));
    if (v_kind.w > 0.5) over(colour, 0.5 * ring(r + 2.7, 1.0));
  }
  o_colour = result;
}`,
  ],
  /** Puts the layer of plain points (see `layer`) into the picture. */
  layer: [
    `${VIEW}
void main() { gl_Position = onScreen((corner() * 0.5 + 0.5) * u_canvas.xy); }`,
    `${HEAD}
uniform vec3 u_ink;
uniform highp sampler2D u_layer;
out vec4 o_colour;
void main() { o_colour = vec4(u_ink, 1.0) * texelFetch(u_layer, ivec2(gl_FragCoord.xy), 0).r; }`,
  ],
  /** One strip along each side, which takes away what is under it. */
  fade: [
    `${VIEW}
uniform float u_fade;
out float v_gone;

void main() {
  vec2 at = corner() * 0.5 + 0.5;
  v_gone = 1.0 - at.y;
  vec2 size = u_canvas.xy;
  float depth = at.y * u_fade * u_canvas.z;
  vec2 p = gl_InstanceID == 0 ? vec2(depth, at.x * size.y)
    : gl_InstanceID == 1 ? vec2(size.x - depth, at.x * size.y)
    : gl_InstanceID == 2 ? vec2(at.x * size.x, depth)
    : vec2(at.x * size.x, size.y - depth);
  gl_Position = onScreen(p);
}`,
    `${HEAD}
in float v_gone;
out vec4 o_colour;
void main() { o_colour = vec4(0.0, 0.0, 0.0, v_gone); }`,
  ],
} as const;

type ProgramName = keyof typeof PROGRAMS;
type Program = { program: WebGLProgram; at: Map<string, WebGLUniformLocation> };
/** One kind of thing on the card: its numbers, and how a shader reads them. */
type Batch = { vao: WebGLVertexArrayObject; buffers: WebGLBuffer[]; room: number[]; count: number };
type BatchName = "back" | "lit" | "glow" | "arrows" | "backDots" | "litDots" | "backMarks" | "litMarks";

const unit = (c: Rgb): Rgb => [c[0] / 255, c[1] / 255, c[2] / 255];

export class GpuPainter {
  readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private parallel: { COMPLETION_STATUS_KHR: number } | null = null;
  private building = new Map<ProgramName, WebGLProgram>();
  private programs: Record<ProgramName, Program> | null = null;
  private batches: Record<BatchName, Batch> | null = null;
  private state: "building" | "ready" | "lost" | "broken" = "building";
  /** Which version of the parts is on the card. */
  private sent = -1;
  private sentOf: Parts | null = null;
  /**
   * Plain points are drawn here first, one brightness per pixel, keeping the brightest. Straight
   * into the picture, points that overlap would add up to dark clumps.
   */
  private layer: { frame: WebGLFramebuffer; texture: WebGLTexture; width: number; height: number } | null = null;
  /** Screen pixels per CSS pixel. */
  private ratio = 1;
  private asked = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private onChange: () => void;

  /** Null when there is no graphics card to use, and the 2D canvas has to do. */
  static create(onChange: () => void): GpuPainter | null {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      // Every shape smooths its own edges.
      antialias: false,
      depth: false,
      stencil: false,
      failIfMajorPerformanceCaveat: true,
    });
    if (!gl) return null;
    // A browser can pretend to have one, on the processor, without owning up to the caveat above.
    // The 2D canvas is the better of the two then.
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    if (!SOFTWARE.test(renderer)) return new GpuPainter(canvas, gl, onChange);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return null;
  }

  constructor(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext, onChange: () => void) {
    this.canvas = canvas;
    this.gl = gl;
    this.onChange = onChange;
    canvas.addEventListener("webglcontextlost", this.onLost);
    canvas.addEventListener("webglcontextrestored", this.onRestored);
    this.build();
  }

  /** The driver was reset or the card went away. Without `preventDefault` it would never return. */
  private onLost = (e: Event) => {
    e.preventDefault();
    this.state = "lost";
    this.onChange();
  };
  private onRestored = () => {
    this.build();
    this.onChange();
  };

  /** Hands the shaders to the driver, which compiles them in the background. */
  private build() {
    const { gl } = this;
    this.state = "building";
    this.programs = null;
    this.batches = null;
    this.layer = null;
    this.sent = -1;
    this.building.clear();
    this.parallel = gl.getExtension("KHR_parallel_shader_compile");
    for (const name of Object.keys(PROGRAMS) as ProgramName[]) {
      const program = gl.createProgram();
      const [vertex, fragment] = PROGRAMS[name];
      for (const [type, source] of [
        [gl.VERTEX_SHADER, vertex],
        [gl.FRAGMENT_SHADER, fragment],
      ] as const) {
        const shader = gl.createShader(type);
        if (!shader) continue;
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
        gl.deleteShader(shader);
      }
      gl.linkProgram(program);
      this.building.set(name, program);
    }
    this.asked = performance.now();
    this.wait(30);
  }

  /** Asks again until the shaders are done, then has the picture drawn once more, with them. Less
   *  and less often, and not for ever: a stuck driver must not keep the computer awake. */
  private wait(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.ready) this.onChange();
      else if (this.state !== "building") return;
      else if (performance.now() - this.asked < PATIENCE_MS) this.wait(Math.min(1000, ms * 1.3));
      else this.fail("the shaders never finished compiling");
    }, ms);
  }

  /** This card won't do. Whoever holds the painter lets go of it, and the 2D canvas draws. */
  private fail(why: string) {
    if (this.state === "broken") return;
    console.error(`Graph: not using the graphics card, ${why}`);
    this.state = "broken";
    this.onChange();
  }
  get broken(): boolean {
    return this.state === "broken";
  }

  /**
   * Whether it can draw this frame. While it can't (still compiling, context lost, or a driver that
   * refuses the shaders) the 2D painter draws everything, so nobody waits for this.
   */
  get ready(): boolean {
    if (this.state === "building") this.finish();
    return this.state === "ready";
  }

  private finish() {
    const { gl, parallel } = this;
    const all = [...this.building];
    if (parallel && all.some(([, p]) => !gl.getProgramParameter(p, parallel.COMPLETION_STATUS_KHR))) return;
    if (gl.isContextLost()) return;
    const programs: Partial<Record<ProgramName, Program>> = {};
    for (const [name, program] of all) {
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        this.fail(`the ${name} shader was refused: ${gl.getProgramInfoLog(program) ?? ""}`);
        return;
      }
      const at = new Map<string, WebGLUniformLocation>();
      const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
      for (let i = 0; i < count; i++) {
        const uniform = gl.getActiveUniform(program, i)?.name.replace("[0]", "");
        const place = uniform && gl.getUniformLocation(program, uniform);
        if (uniform && place) at.set(uniform, place);
      }
      programs[name] = { program, at };
    }
    this.building.clear();
    this.programs = programs as Record<ProgramName, Program>;
    const line = () => this.batch([[3, 3, 3, 3], [LOOK_SIZE]]);
    const dots = () => this.batch([[4, DOT_SIZE - 4]]);
    const marks = () => this.batch([[4, MARK_SIZE - 4]]);
    this.batches = {
      back: line(),
      lit: line(),
      glow: line(),
      arrows: line(),
      backDots: dots(),
      litDots: dots(),
      backMarks: marks(),
      litMarks: marks(),
    };
    gl.bindVertexArray(null);
    this.state = "ready";
  }

  /** One buffer per list, each holding values of the given sizes side by side, one set per shape. */
  private batch(layout: number[][]): Batch {
    const { gl } = this;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    let location = 0;
    const buffers = layout.map((sizes) => {
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      const stride = sizes.reduce((sum, n) => sum + n, 0) * 4;
      let offset = 0;
      for (const size of sizes) {
        gl.enableVertexAttribArray(location);
        gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride, offset);
        gl.vertexAttribDivisor(location, 1);
        offset += size * 4;
        location++;
      }
      return buffer;
    });
    return { vao, buffers, room: buffers.map(() => 0), count: 0 };
  }

  private send(batch: Batch, count: number, ...data: [Float32Array, number][]) {
    const { gl } = this;
    batch.count = count;
    if (!count) return;
    data.forEach(([array, size], i) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, batch.buffers[i]);
      gl.bufferData(gl.ARRAY_BUFFER, array, gl.DYNAMIC_DRAW, 0, count * size);
      if (count * size <= batch.room[i]) return;
      batch.room[i] = count * size;
      // Asking makes the processor wait for the card, so only when it had to find more memory.
      if (gl.getError() === gl.OUT_OF_MEMORY) this.fail("it is out of memory");
    });
  }
  private sendLines = (batch: Batch, lines: Lines) =>
    this.send(batch, lines.count, [lines.points, POINT_SIZE], [lines.look, LOOK_SIZE]);
  private sendDots = (batch: Batch, dots: Dots) => this.send(batch, dots.count, [dots.data, DOT_SIZE]);
  private sendMarks(batch: Batch, marks: Mark[]) {
    const data = new Float32Array(marks.length * MARK_SIZE);
    marks.forEach((m, i) =>
      data.set([m.x, m.y, m.r, m.alpha, +m.accent, m.halo, +m.hollow, +m.ringed], i * MARK_SIZE),
    );
    this.send(batch, marks.length, [data, MARK_SIZE]);
  }

  /**
   * Takes the size of the canvas with the names. `ratio` can't be worked out from it: at 150% a
   * width is rounded to whole pixels, and a point would drift away from its name by as much.
   * Returns whether it can draw at that size. Has to be asked before every `paint`.
   */
  resize(width: number, height: number, ratio: number): boolean {
    const { gl, canvas } = this;
    this.ratio = ratio;
    if (this.layer?.width === width && this.layer.height === height) return true;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    if (gl.isContextLost()) return false;
    if (this.layer) {
      gl.deleteTexture(this.layer.texture);
      gl.deleteFramebuffer(this.layer.frame);
      this.layer = null;
    }
    // A card may quietly give a very large window a smaller picture. The names and what a click hits
    // would then no longer be where the points are.
    if (gl.drawingBufferWidth !== width || gl.drawingBufferHeight !== height) {
      this.fail("the window is too large for it");
      return false;
    }
    const texture = gl.createTexture();
    const frame = gl.createFramebuffer();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!complete) {
      gl.deleteTexture(texture);
      gl.deleteFramebuffer(frame);
      if (!gl.isContextLost()) this.fail("it has no room for the points");
      return false;
    }
    this.layer = { frame, texture, width, height };
    return true;
  }

  /** Turns drawing towards the layer for the points, emptied. */
  private toLayer() {
    const { gl } = this;
    if (!this.layer) return;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.layer.frame);
    gl.bindTexture(gl.TEXTURE_2D, this.layer.texture);
    this.clear();
  }

  clear() {
    const { gl } = this;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  paint(scene: GraphScene, view: View, parts: Parts, back: Mark[], lit: Mark[], theme: GraphTheme) {
    const { gl, programs, batches, canvas, ratio } = this;
    if (!programs || !batches) return;
    if (parts !== this.sentOf || parts.version !== this.sent) {
      this.sentOf = parts;
      this.sent = parts.version;
      this.sendLines(batches.back, parts.back.lines);
      this.sendLines(batches.lit, parts.lit.lines);
      this.sendLines(batches.glow, parts.glow);
      this.sendLines(batches.arrows, parts.arrows);
      this.sendDots(batches.backDots, parts.back.dots);
      this.sendDots(batches.litDots, parts.lit.dots);
    }
    this.sendMarks(batches.backMarks, back);
    this.sendMarks(batches.litMarks, lit);

    const [ink, accent, ground] = [unit(theme.ink), unit(theme.accent), unit(theme.ground)];
    const start = (name: ProgramName) => {
      const { program, at } = programs[name];
      const place = (uniform: string) => at.get(uniform) ?? null;
      gl.useProgram(program);
      gl.uniform4f(place("u_turn"), view.cosYaw, view.sinYaw, view.cosPitch, view.sinPitch);
      gl.uniform3f(place("u_place"), view.scale, view.x, view.y);
      gl.uniform3f(place("u_canvas"), canvas.width, canvas.height, ratio);
      gl.uniform1f(place("u_ratio"), ratio);
      gl.uniform3fv(place("u_ink"), ink);
      gl.uniform3fv(place("u_accent"), accent);
      gl.uniform3fv(place("u_ground"), ground);
      return place;
    };
    const draw = ({ vao, count }: Batch, corners = 4) => {
      gl.bindVertexArray(vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, corners, count);
    };
    // Enough pieces that a corner between two of them is less than a quarter of a pixel off.
    const steps = Math.min(96, Math.max(16, Math.ceil(Math.sqrt(view.scale * ratio * 2.2))));
    const lines = (batch: Batch, deep: boolean, light = 1) => {
      if (!batch.count) return;
      const place = start("line");
      gl.uniform1f(place("u_steps"), steps);
      gl.uniform1f(place("u_light"), light);
      gl.uniform1i(place("u_deep"), +deep);
      gl.uniform4fv(place("u_stretches"), STRETCHES);
      draw(batch, (steps + 1) * 2);
    };
    const dots = (batch: Batch) => {
      if (!batch.count) return;
      this.toLayer();
      gl.blendEquation(gl.MAX);
      gl.uniform1f(start("dot")("u_zoom"), zoomSize(scene.camera.zoom));
      draw(batch);
      gl.blendEquation(gl.FUNC_ADD);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      start("layer");
      gl.bindVertexArray(null);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };
    const marks = (batch: Batch) => {
      if (!batch.count) return;
      start("mark");
      draw(batch);
    };

    gl.viewport(0, 0, canvas.width, canvas.height);
    this.clear();
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    lines(batches.back, true);
    dots(batches.backDots);
    marks(batches.backMarks);

    gl.uniform1f(start("fade")("u_fade"), edgeFade(scene.width, scene.height));
    gl.bindVertexArray(null);
    gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 4);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    lines(batches.glow, false, glowLight(theme.dark));
    lines(batches.lit, false);
    if (batches.arrows.count) {
      start("arrow");
      draw(batches.arrows);
    }
    dots(batches.litDots);
    marks(batches.litMarks);
    gl.bindVertexArray(null);
  }

  /** Gives the card's memory back at once. A browser allows only a handful of contexts. */
  dispose() {
    clearTimeout(this.timer);
    this.canvas.removeEventListener("webglcontextlost", this.onLost);
    this.canvas.removeEventListener("webglcontextrestored", this.onRestored);
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
    this.canvas.remove();
  }
}
