"use client";
import { useEffect, useRef } from "react";

const VERT = `attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }`;

// Thin streams of light drifting left to right across the ground, bending through a slow noise field: value moving
// between chains. A low mint glow sits under the product frame. Kept dim so text stays the brightest thing on screen.
const FRAG = `
precision highp float;
uniform vec2 r; uniform float t;
float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
float fbm(vec2 p){ float v = 0.0, a = 0.5; for (int k = 0; k < 4; k++) { v += a * n(p); p *= 2.03; a *= 0.5; } return v; }
void main(){
  vec2 uv = gl_FragCoord.xy / r; vec2 q = uv; q.x *= r.x / r.y;
  float warp = fbm(vec2(q.x * 0.9 - t * 0.035, q.y * 1.6 + t * 0.02));
  float y = q.y * 26.0 + warp * 7.0;
  float line = smoothstep(0.8, 1.0, 1.0 - abs(fract(y) - 0.5) * 2.0);
  float flow = smoothstep(0.42, 0.9, fbm(vec2(q.x * 2.2 - t * 0.22, floor(y) * 0.37)));
  float streams = line * flow;
  vec3 base = vec3(0.039, 0.047, 0.059);
  vec3 mint = vec3(0.373, 0.831, 0.627);
  float glow = exp(-6.0 * distance(uv, vec2(0.78, 0.42)));
  float fadeL = smoothstep(0.0, 0.55, uv.x);
  vec3 col = base + mint * (streams * 0.42 * fadeL + glow * 0.09) + vec3(0.6, 0.7, 0.8) * streams * 0.05 * fadeL;
  col *= 1.0 - 0.45 * pow(1.0 - uv.y, 3.0);
  gl_FragColor = vec4(col, 1.0);
}`;

export function HeroGround() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const gl = canvas.getContext("webgl", { antialias: false, alpha: false, powerPreference: "low-power", preserveDrawingBuffer: true });
    if (!gl || gl.isContextLost()) { canvas.dataset.fallback = "1"; return; }
    const sh = (type: number, src: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { canvas.dataset.fallback = "1"; return; }
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "p");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const uR = gl.getUniformLocation(prog, "r");
    const uT = gl.getUniformLocation(prog, "t");

    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0, visible = true;
    const start = performance.now();
    const size = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.round(canvas.clientWidth * dpr);
      canvas.height = Math.round(canvas.clientHeight * dpr);
      gl.viewport(0, 0, canvas.width, canvas.height);
    };
    const draw = (now: number) => {
      gl.uniform2f(uR, canvas.width, canvas.height);
      gl.uniform1f(uT, reduce ? 12 : (now - start) / 1000 + 12);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      canvas.dataset.drawn = "1";
      if (!reduce && visible) raf = requestAnimationFrame(draw);
    };
    const ro = new ResizeObserver(() => { size(); if (reduce || !visible) draw(performance.now()); });
    ro.observe(canvas);
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      cancelAnimationFrame(raf);
      if (visible) raf = requestAnimationFrame(draw);
    });
    io.observe(canvas);
    size();
    raf = requestAnimationFrame(draw);
    // No forced loseContext(): React re-runs effects in development, and a lost context cannot be revived.
    return () => { cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); };
  }, []);
  return (
    <>
      {/* Still ground: shows under the shader, and alone where WebGL is unavailable. */}
      <div aria-hidden className="absolute inset-0 bg-[radial-gradient(55%_50%_at_78%_45%,rgb(95_212_160/0.09),transparent_70%),radial-gradient(40%_40%_at_10%_90%,rgb(120_150_200/0.05),transparent_70%)]" />
      <canvas ref={ref} aria-hidden
        className="absolute inset-0 h-full w-full opacity-0 transition-opacity duration-1000 data-[drawn]:opacity-100 data-[fallback]:hidden" />
    </>
  );
}
