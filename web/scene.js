// The picture behind the page, in WebGL. A bed of pins stands for the buyers and a glowing ball for
// the market: it leaps and falls, and the pins catch it. One scene serves the introduction, where
// scrolling changes what happens, and the app, where the live price moves the ball.
import { Camera, Geometry, Mesh, Program, Renderer, Sphere, Transform, Vec3 } from 'ogl';

const RADIUS = 1.15;
const REST = 0.5; // height of the ball's centre when it lies in the pins
const GRAVITY = 15;

const NOISE = `
float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
}`;

const PIN_VERTEX = `
precision highp float;
attribute vec3 position, normal, place;
uniform mat4 viewMatrix, projectionMatrix;
uniform vec3 uBall;
uniform float uTime, uHit, uHitAge, uHole, uLeave, uRise;
varying vec3 vWorld, vNormal;
varying float vDepth, vGone, vDistance;
void main() {
  float d = distance(place.xy, uBall.xz);
  float far = length(place.xy);
  float y = 0.07 * sin(place.x * 0.7 + uTime * 0.9) + 0.07 * sin(place.y * 0.9 - uTime * 0.7 + place.x * 0.3) + place.z * 0.05;
  // The wave that runs out from where the ball landed
  float front = uHitAge * 6.5;
  y += uHit * 0.55 * exp(-uHitAge * 1.1) * sin((d - front) * 1.9) * smoothstep(front + 1.2, front - 0.8, d) * exp(-d * 0.13);
  // Pins reach up around the ball and give way under it
  float near = smoothstep(4.0, 0.2, uBall.y - ${REST.toFixed(2)});
  y += 0.42 * near * exp(-pow(max(0.0, d - 1.0) / 0.85, 2.0)) * step(-1.0, uBall.y);
  if (d < ${RADIUS.toFixed(2)} && uBall.y > -1.0) y = min(y, max(-3.0, uBall.y - sqrt(${(RADIUS * RADIUS).toFixed(4)} - d * d) - 0.03));
  float hole = smoothstep(0.0, 1.0, uHole * 2.2 - far * 0.13 - place.z * 0.35) * smoothstep(5.6, 4.0, far + place.z * 0.9);
  float leave = uLeave * smoothstep(2.1, 2.5, place.x + 0.12 * place.z);
  float start = 1.0 - smoothstep(0.0, 1.0, uRise * 2.0 - far * 0.06);
  y -= hole * 9.0 + leave * 1.15 + start * 6.0;
  vGone = max(hole, leave * 0.75);
  vDepth = position.y;
  vNormal = normal;
  vWorld = vec3(place.x + position.x, y + position.y, place.y + position.z);
  vec4 view = viewMatrix * vec4(vWorld, 1.0);
  vDistance = -view.z;
  gl_Position = projectionMatrix * view;
}`;

const PIN_FRAGMENT = `
precision highp float;
uniform vec3 uBall, uEye;
uniform float uGlow, uPaid, uSweep, uFog, uShare;
varying vec3 vWorld, vNormal;
varying float vDepth, vGone, vDistance;
void main() {
  vec3 n = normalize(vNormal);
  vec3 v = normalize(uEye - vWorld);
  vec3 key = normalize(vec3(-0.45, 0.75, 0.45));
  vec3 rim = normalize(vec3(0.7, 0.35, -0.75));
  float open = smoothstep(-1.7, 0.0, vDepth);        // dark between the pins
  float cap = smoothstep(-0.16, 0.0, vDepth);
  vec3 metal = vec3(0.60, 0.56, 0.53);
  vec3 c = metal * (0.05 + 0.50 * max(dot(n, key), 0.0)) * (0.25 + 0.75 * open);
  c += vec3(1.0, 0.95, 0.9) * pow(max(dot(n, normalize(key + v)), 0.0), 60.0) * 0.85 * open;
  c += vec3(0.75, 0.82, 1.0) * pow(max(dot(n, normalize(rim + v)), 0.0), 18.0) * 0.35 * open;
  // Light from the ball
  vec3 to = uBall - vWorld;
  float d2 = dot(to, to);
  vec3 l = to / sqrt(d2);
  vec3 fire = vec3(1.0, 0.30, 0.05);
  float lit = uGlow / (0.35 + d2 * 0.30);
  c += fire * lit * (0.18 + max(dot(n, l), 0.0)) * (0.3 + 0.7 * open);
  c += vec3(1.0, 0.55, 0.25) * lit * 1.4 * pow(max(dot(n, normalize(l + v)), 0.0), 26.0);
  // Pins that pay for a loan burn at the tip; a pass of light shows them being locked
  float ring = distance(vWorld.xz, uBall.xz);
  c += vec3(1.0, 0.42, 0.10) * uPaid * cap * smoothstep(2.7, 1.2, ring) * 1.3;
  float pass = exp(-pow((length(vWorld.xz) - uSweep) * 0.9, 2.0));
  c += vec3(1.0, 0.93, 0.86) * pass * (0.15 + 0.85 * cap) * 0.9;
  c *= 1.0 - 0.75 * vGone;
  c = c / (0.75 + 0.55 * max(c.r, max(c.g, c.b)));
  float a = smoothstep(uFog, uFog * 0.62, vDistance) * smoothstep(-3.4, -2.2, vDepth);
  gl_FragColor = vec4(c * a, a);
}`;

const BALL_VERTEX = `
precision highp float;
attribute vec3 position, normal;
uniform mat4 modelMatrix, viewMatrix, projectionMatrix;
varying vec3 vWorld, vNormal;
void main() {
  vNormal = normal;
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}`;
const BALL_FRAGMENT = `
precision highp float;
uniform vec3 uEye;
uniform float uTime, uSpin;
varying vec3 vWorld, vNormal;
${NOISE}
void main() {
  vec3 n = normalize(vNormal);
  vec3 v = normalize(uEye - vWorld);
  float face = max(dot(n, v), 0.0);
  float s = sin(uSpin), k = cos(uSpin);
  vec3 p = vec3(n.x, n.y * k - n.z * s, n.y * s + n.z * k) * 2.1;
  float flow = noise(p + noise(p * 1.7 + uTime * 0.18) * 1.6 - vec3(0.0, uTime * 0.12, 0.0));
  float vein = smoothstep(0.42, 0.62, flow) * 0.8 + 0.2 * noise(p * 5.0);
  vec3 c = mix(vec3(0.70, 0.07, 0.0), vec3(1.0, 0.33, 0.03), vein);
  c = mix(c, vec3(1.0, 0.72, 0.34), smoothstep(0.62, 0.86, flow));
  c *= 0.55 + 0.65 * face;
  c += vec3(1.0, 0.42, 0.12) * pow(1.0 - face, 3.0) * 0.9;
  vec3 key = normalize(vec3(-0.45, 0.75, 0.45));
  c += vec3(1.0, 0.95, 0.88) * pow(max(dot(n, normalize(key + v)), 0.0), 90.0) * 0.9;
  gl_FragColor = vec4(min(c, 1.0), 1.0);
}`;
const HALO_VERTEX = `
precision highp float;
attribute vec3 position;
uniform mat4 viewMatrix, projectionMatrix;
uniform vec3 uBall;
varying vec2 vAt;
void main() {
  vAt = position.xy;
  gl_Position = projectionMatrix * (viewMatrix * vec4(uBall, 1.0) + vec4(position.xy * 5.4, 0.0, 0.0));
}`;
const HALO_FRAGMENT = `
precision highp float;
uniform float uGlow;
varying vec2 vAt;
void main() {
  float r = length(vAt);
  float g = pow(max(0.0, 1.0 - r), 2.6) * 0.55 * uGlow;
  gl_FragColor = vec4(vec3(1.0, 0.27, 0.04) * g, 0.0);
}`;

/** A pin: a long shaft with a rounded head whose top is at the origin. */
function pin(gl, places, sides) {
  const r = 0.185;
  const outline = [[r, -3.4, 0], [r, -0.13, 0]];
  for (let i = 1; i <= 3; i++) {
    const a = (i / 3) * (Math.PI / 2);
    outline.push([r * Math.cos(a), -0.13 + 0.13 * Math.sin(a), a]);
  }
  const [position, normal, index] = [[], [], []];
  outline.forEach(([radius, y, tilt], row) => {
    for (let s = 0; s <= sides; s++) {
      const a = (s / sides) * Math.PI * 2;
      position.push(radius * Math.cos(a), y, radius * Math.sin(a));
      normal.push(Math.cos(tilt) * Math.cos(a), Math.sin(tilt), Math.cos(tilt) * Math.sin(a));
      if (row && s) {
        const [d, b] = [row * (sides + 1) + s, (row - 1) * (sides + 1) + s];
        index.push(b - 1, d - 1, b, b, d - 1, d);
      }
    }
  });
  return new Geometry(gl, {
    position: { size: 3, data: new Float32Array(position) },
    normal: { size: 3, data: new Float32Array(normal) },
    index: { data: new Uint16Array(index) },
    place: { instanced: 1, size: 3, data: new Float32Array(places) },
  });
}

/** What happens in each scene. `ball`: play, drop, away, hover or rest. */
const SCENES = {
  play: { ball: 'play', eye: [0, 3.5, 10.6], look: [0, 1.55, 0] },
  gone: { ball: 'drop', hole: 1, eye: [-1.9, 5.4, 10.4], look: [-1.9, 1.5, 0] },
  lock: { ball: 'away', sweep: true, eye: [-1.5, 4.2, 10.5], look: [-1.0, 1.6, 0] },
  price: { ball: 'hover', at: 4.1, eye: [-2.1, 2.5, 12.4], look: [-2.1, 2.7, 0] },
  leave: { ball: 'rest', leave: 1, eye: [-1.2, 4.9, 10.6], look: [-1.2, 1.7, 0] },
  settle: { ball: 'play', paid: 1, eye: [-2.0, 3.6, 10.0], look: [-2.0, 1.9, 0] },
  live: { app: true, ball: 'rest', eye: [0, 3.1, 9.6], look: [0, 1.45, 0] },
  // A liquidation in the app: the price falls on the buyers, the auction runs, they pay.
  rest: { app: true, ball: 'hover', at: 3.1, eye: [-1.4, 3.2, 12.6], look: [-1.4, 2.5, 0] },
  fall: { app: true, ball: 'rest', eye: [0, 3.6, 9], look: [0, 1.3, 0] },
  wait: { app: true, ball: 'rest', sweep: true, eye: [0.8, 4.4, 9.4], look: [0.4, 1.2, 0] },
  paid: { app: true, ball: 'rest', paid: 1, eye: [0, 3.3, 9.6], look: [0, 1.6, 0] },
};

export function createScene(canvas, { still = false } = {}) {
  const small = Math.min(innerWidth, innerHeight) < 600;
  const renderer = new Renderer({ canvas, alpha: true, antialias: true, premultipliedAlpha: true, dpr: Math.min(devicePixelRatio, 1.5) });
  const { gl } = renderer;
  gl.clearColor(0, 0, 0, 0);
  const camera = new Camera(gl, { fov: 34, near: 0.5, far: 60 });
  const world = new Transform();

  // Far pins first, so that their soft edge blends with what is behind them.
  const places = [];
  const gap = 0.44;
  const wide = small ? 9 : 15;
  for (let row = 0, z = -13; z < 7.5; row++, z += gap * 0.866) {
    const reach = Math.min(wide, 3 + (11 - z) * 0.62);
    for (let x = -Math.floor(reach / gap) * gap; x <= reach; x += gap) places.push(x + (row % 2) * gap / 2, z, Math.random());
  }
  const shared = {
    uBall: { value: new Vec3(0, REST, 0) }, uEye: { value: camera.position }, uTime: { value: 0 }, uGlow: { value: 1 },
    uHit: { value: 0 }, uHitAge: { value: 9 }, uHole: { value: 0 }, uLeave: { value: 0 }, uRise: { value: still ? 1 : 0 },
    uPaid: { value: 0 }, uSweep: { value: -9 }, uFog: { value: 26 }, uSpin: { value: 0 },
  };
  const layer = (vertex, fragment, options = {}) => {
    const program = new Program(gl, { vertex, fragment, uniforms: shared, transparent: true, ...options });
    program.setBlendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    return program;
  };
  const add = (geometry, program, order) => {
    const mesh = new Mesh(gl, { geometry, program, frustumCulled: false, renderOrder: order });
    mesh.setParent(world);
    return mesh;
  };
  add(pin(gl, places, small ? 7 : 9), layer(PIN_VERTEX, PIN_FRAGMENT), 1);
  const ball = add(new Sphere(gl, { radius: RADIUS, widthSegments: 48, heightSegments: 32 }), layer(BALL_VERTEX, BALL_FRAGMENT), 2);
  add(new Geometry(gl, { position: { size: 3, data: new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]) } }),
    layer(HALO_VERTEX, HALO_FRAGMENT, { depthTest: false, depthWrite: false }), 3);

  let scene = SCENES.play;
  let host;
  let [y, speed, rested, clock, last, frame, shown] = [still ? REST : 7, 0, 0, 0, 0, 0, true];
  const eye = new Vec3(...scene.eye).add(new Vec3(0, 1.5, 2));
  const look = new Vec3(...scene.look);
  const pointer = { x: 0, y: 0 };

  function fall(dt) {
    const mode = scene.ball;
    if (y < -8 && (mode === 'drop' || mode === 'away')) { [y, speed] = [-8.01, 0]; return; }
    if (y < -3 && mode !== 'drop' && mode !== 'away') [y, speed] = [8, 0];
    if (mode === 'away') { y += (y > REST + 0.6 ? 14 : -10) * dt; if (y > 9) [y, speed] = [-8.01, 0]; return; }
    if (mode === 'hover') {
      const goal = scene.at + 0.16 * Math.sin(clock * 1.7) + 0.09 * Math.sin(clock * 4.3);
      speed += ((goal - y) * 26 - speed * 6.5) * dt;
      y += speed * dt;
      return;
    }
    speed -= GRAVITY * dt;
    if (y < REST + 0.55 && !(mode === 'drop' && shared.uHole.value > 0.25)) {
      if (speed < -4) [shared.uHit.value, shared.uHitAge.value] = [Math.min(1, -speed / 11), 0];
      // The pins give, push back and settle.
      speed += (GRAVITY + (REST - y) * 95 - speed * 8.5) * dt;
      rested = Math.abs(speed) < 0.25 ? rested + dt : 0;
      if (mode === 'play' && rested > 1.5) [speed, rested] = [13.6, 0];
    }
    y += speed * dt;
  }

  function step(dt) {
    clock += dt;
    shared.uTime.value = clock;
    shared.uHitAge.value += dt;
    shared.uRise.value = Math.min(1, shared.uRise.value + dt / 1.6);
    const ease = (now, goal, rate) => now + (goal - now) * (1 - Math.exp(-dt * rate));
    shared.uHole.value = ease(shared.uHole.value, scene.hole ?? 0, scene.hole ? 2.2 : 1.6);
    shared.uLeave.value = ease(shared.uLeave.value, scene.leave ?? 0, 1.6);
    shared.uPaid.value = ease(shared.uPaid.value, scene.paid && y < REST + 0.8 ? 1 : 0, 5);
    shared.uSweep.value = scene.sweep ? (shared.uSweep.value + dt * 5) % 22 : Math.min(40, shared.uSweep.value + dt * 14);
    for (let left = dt; left > 0; left -= 0.004) fall(Math.min(left, 0.004));
    shared.uSpin.value += dt * (0.25 + speed * 0.12);
    aim(ease);
  }

  function aim(ease) {
    const aspect = renderer.width / renderer.height;
    const tall = aspect < 1 ? 1 + (1 - aspect) * 0.75 : 1;
    const side = aspect < 1 ? 0 : 1;
    const goal = [
      scene.eye[0] * side + pointer.x * 0.9,
      scene.eye[1] * tall - pointer.y * 0.5,
      scene.eye[2] * tall,
    ];
    ['x', 'y', 'z'].forEach((axis, i) => {
      eye[axis] = ease(eye[axis], goal[i], 2.2);
      // On a tall screen the words are above the picture, not beside it.
      const words = !side && scene !== SCENES.play && !scene.app ? 1.7 : 0;
      look[axis] = ease(look[axis], [scene.look[0] * side, scene.look[1] + words, 0][i], 2.6);
    });
    camera.position.copy(eye);
    camera.lookAt(look);
    shared.uFog.value = 21 * tall;
    shared.uBall.value.set(0, y, 0);
    ball.position.set(0, y, 0);
    shared.uGlow.value = Math.max(0, Math.min(1, (y + 7) / 4));
  }

  // If the machine cannot keep up, draw fewer pixels rather than fewer frames.
  let [slow, counted] = [0, 0];
  function pace(ms) {
    if (ms > 100) return;
    counted++;
    if (ms > 22) slow++;
    if (counted < 30) return;
    if (slow > 9 && renderer.dpr > 0.7) { renderer.dpr = Math.max(0.7, renderer.dpr * 0.8); fit(); }
    [slow, counted] = [0, 0];
  }

  const draw = () => renderer.render({ scene: world, camera, sort: true });
  function tick(now) {
    frame = requestAnimationFrame(tick);
    const ms = now - last;
    last = now;
    pace(ms);
    step(Math.min(0.05, ms / 1000));
    draw();
  }
  function play() {
    cancelAnimationFrame(frame);
    if (!shown || !host?.clientWidth) return;
    if (still) {
      if (scene.ball === 'hover') y = scene.at;
      else y = scene.ball === 'drop' || scene.ball === 'away' ? -8.01 : REST;
      speed = 0;
      [shared.uHole.value, shared.uLeave.value, shared.uPaid.value] = [scene.hole ?? 0, scene.leave ?? 0, scene.paid ?? 0];
      aim((_, goal) => goal);
      draw();
      return;
    }
    last = performance.now();
    frame = requestAnimationFrame(tick);
  }
  function fit() {
    if (!host?.clientWidth) return;
    renderer.setSize(host.clientWidth, host.clientHeight);
    camera.perspective({ aspect: host.clientWidth / host.clientHeight });
    draw();
  }

  const sizes = new ResizeObserver(() => { fit(); play(); });
  const sight = new IntersectionObserver((entries) => { shown = entries.at(-1).isIntersecting; play(); });
  addEventListener('pointermove', (event) => {
    if (event.pointerType === 'touch') return;
    pointer.x = (event.clientX / innerWidth) * 2 - 1;
    pointer.y = (event.clientY / innerHeight) * 2 - 1;
  }, { passive: true });

  return {
    /** Move the picture into another part of the page. */
    mount(element) {
      if (host) { sizes.unobserve(host); sight.unobserve(host); }
      host = element;
      host.append(canvas);
      sizes.observe(host);
      sight.observe(host);
    },
    show(name) {
      scene = SCENES[name];
      rested = 0;
      if (still) play();
    },
    /** The app's state: the ball flies as far as the market is above the buyers' price. */
    live(price, promised, covered) {
      const above = promised > 0 ? Math.log(Math.max(1, price / promised)) / Math.log(110) : 0;
      scene = above > 0.15
        ? { ...SCENES.live, ball: 'hover', at: REST + 1 + 1.9 * above, eye: [-1.2, 3, 13.2], look: [-1.2, 2.1, 0], hole: covered > 0.5 ? 0 : 1 }
        : { ...SCENES.live, hole: covered > 0.5 ? 0 : 1 };
      if (still) play();
    },
  };
}
