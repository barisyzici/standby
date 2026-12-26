// The introduction, and moving between it and the app. The app and the Stellar SDK load separately,
// so that this page is light.
import '@fontsource-variable/archivo/wdth.css';
import deployment from '../deployments/testnet.json';
import { createChart } from './chart.js';
import { createScene } from './scene.js';

const $ = (selector) => document.querySelector(selector);
const EXPLORER = 'https://stellar.expert/explorer/testnet';
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---- The picture: scrolling through the introduction changes what happens in it ----

let picture;
try {
  picture = createScene($('#picture'), { still });
} catch (error) {
  // Without WebGL the page is still complete, only plainer.
  console.warn(error);
  $('#picture').remove();
}
let chapter = 'play';
const chapters = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    chapter = entry.target.dataset.scene;
    picture?.show(chapter);
  }
}, { rootMargin: '-50% 0px -49% 0px' });
for (const scene of document.querySelectorAll('[data-scene]')) chapters.observe(scene);
let live; // the pool's latest state
let shown = null; // a scene the app shows instead of it
const drawLive = () => {
  if (live && !shown && !$('#app').hidden) picture?.live(live.market, live.promised, live.covered);
};
addEventListener('standby', ({ detail }) => { live = detail; drawLive(); });
addEventListener('standby-scene', ({ detail }) => {
  shown = detail;
  if ($('#app').hidden) return;
  if (shown) picture?.show(shown);
  else drawLive();
});

// ---- Move the price and see what each pool would lend ----

const PROMISED = 0.976; // what the buyers in the example would pay on average
const [LOW, MIDDLE, HIGH] = [0.8, 0.99, 106];
const dial = $('#dial');
const priceAt = (v) => v < 250 ? LOW + (MIDDLE - LOW) * (v / 250) : MIDDLE * (HIGH / MIDDLE) ** ((v - 250) / 750);
const lends = (p) => `$${Math.round(100 * p * 0.9).toLocaleString('en-US')}`;

// Until the visitor takes over, the market keeps jumping: seconds, and where the dial is by then.
const SHOW = [[0, 252], [1.6, 252], [2.1, 1000], [5, 1000], [5.6, 252], [7.4, 252], [8, 95], [9.8, 95], [10.6, 252]];
let touched = false;
function perform(clock) {
  if (touched) return;
  const now = clock % SHOW.at(-1)[0];
  const next = SHOW.findIndex(([time]) => time > now);
  const [[from, a], [to, b]] = [SHOW[next - 1], SHOW[next]];
  const t = (now - from) / (to - from);
  setDial(a + (b - a) * t * t * (3 - 2 * t));
}
const chart = createChart($('#chart'), { promised: PROMISED, still, onFrame: perform });
function setDial(value) {
  if (Number(dial.value) !== Math.round(value)) dial.value = value;
  const price = priceAt(value);
  const [plain, guarded] = [lends(price), lends(Math.min(price, PROMISED))];
  chart.set(price);
  $('#try-plain').textContent = plain;
  $('#try-guarded').textContent = guarded;
  // The market's figure is as large as its claim.
  $('#try-plain').style.transform = `scale(${0.5 + 0.5 * Math.max(0, Math.log(price)) / Math.log(HIGH)})`;
  dial.style.setProperty('--at', `${value / 10}%`);
  if (touched) dial.setAttribute('aria-valuetext', `$${price.toFixed(2)}. The market pool lends ${plain}, the Standby pool ${guarded}.`);
}
for (const event of ['pointerdown', 'focus']) dial.addEventListener(event, () => { touched = true; });
dial.addEventListener('input', () => { touched = true; setDial(Number(dial.value)); });
setDial(still ? 1000 : 252);

const proof = (key) => `${EXPLORER}/tx/${deployment.steps.find((s) => s.key === key).tx}`;
$('#proof-plain').href = proof('drain');
$('#proof-guarded').href = proof('refused');
$('#contract-link').href = `${EXPLORER}/contract/${deployment.contracts.standby}`;

// ---- Moving between the two ----

const loadApp = () => import('./app.js');
let homeScroll = 0;

function show(name) {
  const app = name === 'app';
  if ($('#app').hidden === !app) return;
  if (app) homeScroll = scrollY;
  $('#home').hidden = app;
  $('#app').hidden = !app;
  picture?.mount($(app ? '#live-stage' : '#stage'));
  picture?.show(app ? 'live' : chapter);
  document.documentElement.style.scrollBehavior = 'auto';
  scrollTo(0, app ? 0 : homeScroll);
  document.documentElement.style.scrollBehavior = '';
  loadApp().then((m) => (app ? m.start() : m.stop())).catch((error) => {
    // A link to a pool can be wrong; then the app says so itself.
    const known = error.constructor.visible;
    if (known) {
      $('#app').classList.add('lost');
      $('#wall-title').textContent = 'Not a Standby pool';
    }
    $('#wall-summary').textContent = known ? error.message
      : 'The app could not be loaded. Check your connection and reload the page.';
  });
}
function route() {
  const name = location.hash === '#app' ? 'app' : 'home';
  if ($('#app').hidden === (name !== 'app')) return;
  if (!document.startViewTransition) return show(name);
  // The page changes even when the browser skips the animation, so a skipped one is no error.
  const change = document.startViewTransition(() => show(name));
  change.ready.catch(() => {});
  change.finished.catch(() => {});
}
const custom = new URLSearchParams(location.search).has('pool');
for (const link of document.querySelectorAll('a[href="#"], a[href="#app"]')) {
  if (custom) { // the introduction is about the demo's pool, so leave this one
    if (link.getAttribute('href') === '#') link.href = './';
    continue;
  }
  link.addEventListener('click', (event) => {
    event.preventDefault();
    const hash = link.getAttribute('href');
    if (hash === '#' && !$('#home').hidden) return scrollTo(0, 0);
    history.pushState(null, '', hash === '#' ? location.pathname : hash);
    route();
  });
}
addEventListener('popstate', route);

picture?.mount($('#stage'));
if (location.hash === '#app') show('app');
else (window.requestIdleCallback ?? setTimeout)(() => loadApp().catch(() => {}), { timeout: 3000 });
