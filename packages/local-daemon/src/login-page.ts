/**
 * The one-time sign-in page served by `hivelink login` on localhost.
 *
 * Design adapted from "Smoke Login" by Aakash Mehra: a split page whose left half
 * is a small stack of paper with live smoke (one WebGL fragment shader, domain-
 * warped noise) and the right half is the form. HiveLink's version runs in honey
 * and gold instead of acid green, adds a faint honeycomb, and has a single Google
 * button because Google is the only way to sign in to HiveLink.
 *
 * It is a self-contained HTML document (no build step, no framework) because the
 * CLI must serve it without a running web app. The Phase 3 dashboard will carry
 * the same design as a Next.js + Tailwind + shadcn component.
 */

export const FIREBASE_JS_VERSION = "13.5.0";

export interface LoginPageConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
}

const GRAIN =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='180' height='180'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.8' numOctaves='3' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 .5 0 0 0 0 .5 0 0 0 0 .5 0 0 0 .6 0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E\")";

// Seamless hexagon tile (56 x 100): the hive.
const HONEYCOMB =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='56' height='100' viewBox='0 0 56 100'%3E%3Cpath d='M28 66L0 50L0 16L28 0L56 16L56 50L28 66L28 100' fill='none' stroke='%23f5b301' stroke-width='1'/%3E%3Cpath d='M28 0L28 34L0 50L0 84L28 100L56 84L56 50L28 34' fill='none' stroke='%23f5b301' stroke-width='1'/%3E%3C/svg%3E\")";

const FRAG = `
precision highp float;
uniform vec2 uRes;
uniform float uTime;
uniform vec2 uMouse;
uniform float uDark;
float hash(vec2 p){ p = fract(p * vec2(234.34, 435.345)); p += dot(p, p + 34.23); return fract(p.x * p.y); }
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p), u = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p){
  float v = 0., a = .5;
  mat2 r = mat2(.8, .6, -.6, .8);
  for (int i = 0; i < 5; i++) { v += a * noise(p); p = r * p * 2.02 + vec2(1.7, 9.2); a *= .5; }
  return v;
}
void main(){
  vec2 uv = gl_FragCoord.xy / uRes;
  float ar = uRes.x / uRes.y;
  vec2 p = vec2(uv.x * ar, uv.y) * 1.25;
  float t = uTime * .07;
  vec2 d = p - vec2(uMouse.x * ar, uMouse.y) * 1.25;
  float k = exp(-dot(d, d) * 1.6);
  p += vec2(-d.y, d.x) * k * .55;
  vec2 q = vec2(fbm(p + vec2(0., t)), fbm(p + vec2(5.2, 1.3) - t * .8));
  vec2 r = vec2(fbm(p + 3. * q + vec2(1.7, 9.2) + t * 1.2), fbm(p + 3. * q + vec2(8.3, 2.8) - t));
  float f = fbm(p + 2.6 * r + vec2(t * .4, -t * .3));
  float smoke = smoothstep(.3, .85, f);
  smoke *= smoke;
  float wisp = smoothstep(.55, .75, f) * (1. - smoothstep(.75, .95, f));
  float vein = (1. - smoothstep(.0, .04, abs(f - .58))) * smoothstep(.42, .62, r.y);
  vec3 honey = vec3(1., .72, .12);
  vec3 paper = vec3(.973, .961, .933);
  vec3 lit = mix(paper, vec3(.09, .075, .045), smoke * .9);
  lit = mix(lit, vec3(.76, .48, .02), vein * .75);
  lit += (1. - smoke) * wisp * .03;
  vec3 night = mix(vec3(.05, .043, .03), vec3(.035, .03, .022), uv.y);
  vec3 drk = night + vec3(.82, .78, .7) * smoke * .58 + vec3(.95, .9, .8) * wisp * .08;
  drk += honey * vein * .9;
  vec3 col = mix(lit, drk, uDark);
  col += (hash(gl_FragCoord.xy + fract(t)) - .5) / 255.;
  gl_FragColor = vec4(col, 1.);
}`;

const CSS = `
:root { color-scheme: dark light; }
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; }
body {
  font-family: Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  -webkit-font-smoothing: antialiased;
}
.page[data-theme="dark"] {
  --bg:#0d0b08; --paper:#14110c; --sheet:#1c1810; --ink:#f2ede3; --muted:#9a9184; --line:#2a251c;
  --field:#17130d; --accent:#f5b301; --accent-soft:#f5b30126; --btn:#f5b301; --btn-ink:#140f02; --grain-blend:soft-light; --comb:.07;
}
.page[data-theme="light"] {
  --bg:#f1ece2; --paper:#f8f5ee; --sheet:#e8e1d3; --ink:#17130b; --muted:#756c5e; --line:#ddd4c3;
  --field:#fcfaf5; --accent:#b77900; --accent-soft:#b7790022; --btn:#17130b; --btn-ink:#f8f5ee; --grain-blend:multiply; --comb:.10;
}
.page {
  position: relative; min-height: 100dvh; display: grid; grid-template-columns: minmax(0,1fr); gap: 12px;
  padding: 12px; background: var(--bg); color: var(--ink); overflow-x: clip; transition: background-color .7s, color .7s;
}
@media (min-width: 1024px) { .page { grid-template-columns: 1.08fr 1fr; } }
.grain { pointer-events:none; position:absolute; inset:0; background-image:${GRAIN}; mix-blend-mode:var(--grain-blend); }
.page > .grain { opacity:.4; z-index:0; }
.art { position:relative; z-index:1; min-height:42vh; }
@media (min-width: 1024px) { .art { min-height:0; } }
.sheet { position:absolute; inset:0; border-radius:28px; transition:background-color .7s; }
.sheet.a { transform:rotate(-1.4deg); background:var(--sheet); box-shadow:0 1px 2px rgb(0 0 0/.06); }
.sheet.b { transform:rotate(.9deg); background:var(--paper); box-shadow:0 1px 2px rgb(0 0 0/.06),0 8px 24px -12px rgb(0 0 0/.18); }
.canvas-wrap { position:relative; height:100%; overflow:hidden; border-radius:28px; background:var(--paper);
  box-shadow:0 1px 0 rgb(255 255 255/.06) inset,0 1px 2px rgb(0 0 0/.08),0 24px 48px -24px rgb(0 0 0/.35); transition:background-color .7s; }
canvas { position:absolute; inset:0; width:100%; height:100%; display:block; }
.comb { pointer-events:none; position:absolute; inset:0; background-image:${HONEYCOMB}; background-size:56px 100px; opacity:var(--comb);
  -webkit-mask-image:radial-gradient(120% 90% at 85% 15%, #000 10%, transparent 70%); mask-image:radial-gradient(120% 90% at 85% 15%, #000 10%, transparent 70%); }
.canvas-wrap .grain { opacity:.6; }
.brand { position:absolute; left:24px; top:22px; display:flex; align-items:center; gap:9px; font-size:15px; font-weight:600; letter-spacing:-.02em; }
.brand svg { width:22px; height:22px; color:var(--accent); }
.tag { position:absolute; left:24px; right:24px; bottom:24px; max-width:23rem; }
.tag .big { margin:0; font-size:28px; font-weight:500; line-height:1.1; letter-spacing:-.035em; }
.tag .big em { font-style:normal; color:var(--accent); }
.tag .small { margin:8px 0 0; font-size:13px; color:var(--muted); }
@media (max-width: 639px) { .tag { display:none; } }
.formside { position:relative; z-index:1; display:flex; align-items:center; justify-content:center; padding:64px 20px; }
@media (min-width: 640px) { .formside { padding:64px 40px; } }
.panel { width:100%; max-width:360px; }
h1 { margin:0; font-size:34px; font-weight:600; line-height:1; letter-spacing:-.045em; }
.sub { margin:12px 0 0; font-size:15px; line-height:1.5; color:var(--muted); }
.steps { margin:28px 0 0; padding:0; list-style:none; display:grid; gap:10px; }
.steps li { display:flex; gap:12px; align-items:flex-start; font-size:14px; line-height:1.45; }
.steps .n { flex:none; width:22px; height:22px; border-radius:7px; display:grid; place-items:center; font-size:12px; font-weight:600;
  color:var(--accent); background:var(--accent-soft); border:1px solid color-mix(in oklab, var(--accent) 35%, transparent); }
.btn { margin-top:28px; position:relative; display:flex; width:100%; height:52px; align-items:center; justify-content:center; gap:10px;
  border:0; border-radius:14px; cursor:pointer; font:inherit; font-size:15px; font-weight:600; background:var(--btn); color:var(--btn-ink);
  box-shadow:0 1px 0 rgb(255 255 255/.22) inset,0 1px 2px rgb(0 0 0/.2),0 10px 24px -12px rgb(0 0 0/.5);
  transition:transform .3s cubic-bezier(.22,1,.36,1), box-shadow .3s, background-color .7s, color .7s; }
.btn:hover { box-shadow:0 1px 0 rgb(255 255 255/.22) inset,0 1px 2px rgb(0 0 0/.2),0 16px 34px -12px var(--accent); }
.btn:active { transform:scale(.985); }
.btn:disabled { opacity:.8; cursor:default; }
.btn:focus-visible, .switch:focus-visible { outline:2px solid var(--accent); outline-offset:3px; }
.btn .g { width:20px; height:20px; padding:2px; border-radius:6px; background:#fff; }
.btn .arrow { width:16px; height:16px; transition:transform .3s; }
.btn:hover .arrow { transform:translateX(2px); }
.spin { width:18px; height:18px; animation:spin 1s linear infinite; }
@keyframes spin { to { transform:rotate(360deg); } }
.status { min-height:22px; margin:14px 0 0; font-size:13px; line-height:1.5; color:var(--muted); }
.status.err { color:#e5484d; }
.done { margin-top:28px; padding:18px; border-radius:16px; border:1px solid color-mix(in oklab, var(--accent) 40%, var(--line));
  background:color-mix(in oklab, var(--accent) 8%, var(--field)); display:none; }
.done.show { display:block; animation:rise .7s cubic-bezier(.22,1,.36,1) both; }
.done .row { display:flex; gap:12px; align-items:center; font-weight:600; font-size:15px; }
.done .row svg { width:22px; height:22px; color:var(--accent); flex:none; }
.done p { margin:8px 0 0 34px; font-size:13px; color:var(--muted); }
.fine { margin-top:36px; padding-top:18px; border-top:1px solid var(--line); font-size:12px; line-height:1.6; color:var(--muted); }
.fine b { color:var(--ink); font-weight:500; }
.switch { position:absolute; right:12px; top:12px; display:flex; align-items:center; gap:8px; height:36px; padding:0 14px 0 10px;
  border-radius:999px; border:1px solid var(--line); background:var(--field); color:var(--ink); font:inherit; font-size:13px; font-weight:500;
  cursor:pointer; box-shadow:0 1px 2px rgb(0 0 0/.05); transition:transform .3s, background-color .7s, border-color .7s, color .7s; }
@media (min-width: 640px) { .switch { right:24px; top:24px; } }
.switch:active { transform:scale(.95); }
.switch svg { width:16px; height:16px; }
.switch .icon { display:grid; place-items:center; animation:pop .45s cubic-bezier(.34,1.56,.64,1); }
@keyframes pop { from { opacity:0; transform:rotate(-90deg) scale(.6); filter:blur(4px); } }
.rise { opacity:0; animation:rise .9s cubic-bezier(.22,1,.36,1) both; animation-delay:calc(.15s + var(--i) * .07s); }
@keyframes rise { from { opacity:0; transform:translateY(10px); filter:blur(10px); } to { opacity:1; transform:none; filter:blur(0); } }
@media (prefers-reduced-motion: reduce) {
  .rise, .done.show { animation:fade .4s both; animation-delay:0s; }
  @keyframes fade { from { opacity:0; } to { opacity:1; } }
  .switch .icon, .spin { animation:none; }
}
`;

const ICON = {
  hive: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M12 2.5l4 2.3v4.6l-4 2.3-4-2.3V4.8z"/><path d="M8 11.7l4 2.3v4.6l-4 2.3-4-2.3V14z"/><path d="M16 11.7l4 2.3v4.6l-4 2.3-4-2.3V14z"/></svg>`,
  google: `<svg class="g" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg>`,
  arrow: `<svg class="arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M12 5l7 7-7 7"/></svg>`,
  spin: `<svg class="spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.22-8.56"/></svg>`,
  check: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="m8 12 3 3 5-6"/></svg>`,
  moon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>`,
  sun: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`,
};

/** JSON safe to place inside a <script> element. */
const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

export function renderLoginPage(cfg: LoginPageConfig, state: string): string {
  const conf = scriptJson({ apiKey: cfg.apiKey, authDomain: cfg.authDomain, projectId: cfg.projectId });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark light">
<title>Sign in · HiveLink</title>
<style>${CSS}</style>
</head>
<body>
<div class="page" id="page" data-theme="dark">
  <div class="grain" aria-hidden="true"></div>

  <section class="art" aria-hidden="true">
    <div class="sheet a"></div>
    <div class="sheet b"></div>
    <div class="canvas-wrap">
      <canvas id="smoke"></canvas>
      <div class="comb"></div>
      <div class="grain"></div>
      <div class="brand rise" style="--i:0">${ICON.hive}HiveLink</div>
      <div class="tag rise" style="--i:1">
        <p class="big">Many agents.<br><em>One shared mind.</em></p>
        <p class="small">Your coding agents, in sync with your team.</p>
      </div>
    </div>
  </section>

  <section class="formside">
    <button class="switch" id="switch" type="button" aria-label="Switch to light mode"><span class="icon" id="switchIcon">${ICON.moon}</span><span id="switchLabel">Dark</span></button>
    <main class="panel">
      <h1 class="rise" style="--i:2">Sign in to HiveLink</h1>
      <p class="sub rise" style="--i:3">Use your Google account. This computer stays signed in, so you can join any room with just a code.</p>
      <ol class="steps rise" style="--i:4">
        <li><span class="n">1</span><span>Continue with Google and pick your account.</span></li>
        <li><span class="n">2</span><span>Come back to your terminal.</span></li>
        <li><span class="n">3</span><span>Run <b>hivelink join &lt;code&gt;</b> to join a room.</span></li>
      </ol>
      <div class="rise" style="--i:5">
        <button class="btn" id="go" type="button">${ICON.google}<span id="goLabel">Continue with Google</span>${ICON.arrow}</button>
        <p class="status" id="msg" role="status" aria-live="polite"></p>
      </div>
      <div class="done" id="done" role="status" aria-live="polite">
        <div class="row">${ICON.check}<span id="doneName">You're signed in</span></div>
        <p>You can close this tab and go back to the terminal.</p>
      </div>
      <p class="fine rise" style="--i:6">Only your <b>name</b>, <b>email</b> and a <b>sign-in token</b> go back to the <b>hivelink</b> command on this computer. Nothing is posted anywhere else, and your room data never touches Google.</p>
    </main>
  </section>
</div>

<script>
(function(){
  var page = document.getElementById("page"), sw = document.getElementById("switch");
  var icon = document.getElementById("switchIcon"), label = document.getElementById("switchLabel");
  var ICONS = { dark: ${scriptJson(ICON.moon)}, light: ${scriptJson(ICON.sun)} };
  function apply(t){
    page.setAttribute("data-theme", t);
    icon.innerHTML = ICONS[t]; icon.style.animation = "none"; void icon.offsetWidth; icon.style.animation = "";
    label.textContent = t === "dark" ? "Dark" : "Light";
    sw.setAttribute("aria-label", t === "dark" ? "Switch to light mode" : "Switch to dark mode");
    window.__hlDark = t === "dark" ? 1 : 0;
    if (window.__hlRedraw) window.__hlRedraw();
  }
  var saved = null; try { saved = localStorage.getItem("hivelink-theme"); } catch (e) {}
  apply(saved === "light" ? "light" : "dark");
  sw.addEventListener("click", function(){
    var t = page.getAttribute("data-theme") === "dark" ? "light" : "dark";
    try { localStorage.setItem("hivelink-theme", t); } catch (e) {}
    apply(t);
  });

  // Smoke: one fragment shader, rendered small and upscaled, 30 fps, still under reduced motion.
  var canvas = document.getElementById("smoke");
  var gl = canvas.getContext("webgl", { antialias: false, alpha: false, depth: false });
  if (!gl) return;
  function sh(type, src){ var s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; }
  var prog = gl.createProgram();
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, "attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}"));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, ${scriptJson(FRAG)}));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,3,-1,-1,3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  var uRes = gl.getUniformLocation(prog, "uRes"), uTime = gl.getUniformLocation(prog, "uTime");
  var uMouse = gl.getUniformLocation(prog, "uMouse"), uDark = gl.getUniformLocation(prog, "uDark");
  var reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  var start = performance.now(), mouse = { x:.7, y:.4, tx:.7, ty:.4 }, shade = window.__hlDark, time = 40, raf = 0, last = 0;
  function draw(){ gl.uniform2f(uRes, canvas.width, canvas.height); gl.uniform1f(uTime, time); gl.uniform2f(uMouse, mouse.x, mouse.y); gl.uniform1f(uDark, shade); gl.drawArrays(gl.TRIANGLES, 0, 3); }
  function loop(now){
    raf = requestAnimationFrame(loop);
    if (now - last < 1000/30 - 2) return;
    var dt = Math.min((now - last)/1000, .1); last = now; time = 40 + (now - start)/1000;
    mouse.x += (mouse.tx - mouse.x) * Math.min(1, dt*2.2); mouse.y += (mouse.ty - mouse.y) * Math.min(1, dt*2.2);
    shade += (window.__hlDark - shade) * Math.min(1, dt*3.5);
    draw();
  }
  function play(){ cancelAnimationFrame(raf); if (reduce.matches) draw(); else raf = requestAnimationFrame(loop); }
  window.__hlRedraw = function(){ if (reduce.matches) { shade = window.__hlDark; draw(); } };
  canvas.parentElement.addEventListener("pointermove", function(e){ var b = canvas.getBoundingClientRect(); mouse.tx = (e.clientX - b.left)/b.width; mouse.ty = 1 - (e.clientY - b.top)/b.height; });
  new ResizeObserver(function(){ var s = Math.min(window.devicePixelRatio || 1, 2) * .4; canvas.width = Math.max(1, Math.round(canvas.clientWidth*s)); canvas.height = Math.max(1, Math.round(canvas.clientHeight*s)); gl.viewport(0, 0, canvas.width, canvas.height); draw(); }).observe(canvas);
  reduce.addEventListener("change", play);
  play();
})();
</script>

<script type="module">
import { initializeApp } from "https://www.gstatic.com/firebasejs/${FIREBASE_JS_VERSION}/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup } from "https://www.gstatic.com/firebasejs/${FIREBASE_JS_VERSION}/firebase-auth.js";
const auth = getAuth(initializeApp(${conf}));
const go = document.getElementById("go"), goLabel = document.getElementById("goLabel"), msg = document.getElementById("msg");
const IDLE = go.innerHTML, SPIN = ${scriptJson(ICON.spin)};
const say = (t, err) => { msg.textContent = t; msg.className = "status" + (err ? " err" : ""); };
go.addEventListener("click", async () => {
  go.disabled = true; go.innerHTML = SPIN + "<span>Waiting for Google...</span>"; say("");
  try {
    const { user } = await signInWithPopup(auth, new GoogleAuthProvider());
    go.innerHTML = SPIN + "<span>Finishing sign-in...</span>";
    const res = await fetch("/callback", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: ${scriptJson(state)}, uid: user.uid, displayName: user.displayName || "", email: user.email || "", refreshToken: user.refreshToken }) });
    if (!res.ok) throw new Error("HiveLink rejected the sign-in: " + (await res.text()));
    go.style.display = "none"; say("");
    document.getElementById("doneName").textContent = "Signed in as " + (user.displayName || user.email || "you");
    document.getElementById("done").classList.add("show");
  } catch (e) {
    go.disabled = false; go.innerHTML = IDLE;
    const code = e && e.code ? String(e.code) : "";
    say(code === "auth/popup-closed-by-user" ? "The Google window was closed. Try again when you're ready."
      : code === "auth/popup-blocked" ? "Your browser blocked the Google window. Allow pop-ups for localhost and try again."
      : "Sign-in failed: " + (e && e.message ? e.message : e), true);
  }
});
</script>
</body>
</html>`;
}
