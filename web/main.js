// The introduction, and moving between it and the app. The app and the Stellar SDK load separately,
// so that this page is light.
import '@fontsource-variable/geist';
import deployment from '../deployments/testnet.json';
import { book } from './book.js';
import { field } from './field.js';

const $ = (selector) => document.querySelector(selector);
const EXPLORER = 'https://stellar.expert/explorer/testnet';
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

field($('#field'), { still });

// ---- How it works: the picture follows the text being read ----

const PROMISED = 0.976; // what the three buyers in the picture would pay on average
const SCENES = {
  lock: { showMarket: false },
  price: { market: 106, level: PROMISED, labels: { market: 'Market $106', level: 'Pool lends on $0.976' } },
  leave: { market: 1, level: 0.93, leaving: true, labels: { market: 'Market $1.00', level: 'Pool lends on less each day' } },
  settle: { market: 0.86, spent: 5, labels: { market: 'Market $0.86' } },
};
const picture = book($('#book'), { still });
const steps = [...document.querySelectorAll('[data-step]')];
function choose(step) {
  if (step.classList.contains('now')) return;
  for (const s of steps) s.classList.toggle('now', s === step);
  picture.set(SCENES[step.dataset.step]);
}
const reading = new IntersectionObserver((entries) => {
  for (const entry of entries) if (entry.isIntersecting) choose(entry.target);
}, { rootMargin: '-58% 0px -41% 0px' });
for (const step of steps) reading.observe(step);
choose(steps[0]);

// ---- Move the price and see what each pool would lend ----

const dial = $('#dial');
const [LOW, MIDDLE, HIGH] = [0.8, 0.99, 106];
const priceAt = (v) => v < 250 ? LOW + (MIDDLE - LOW) * (v / 250) : MIDDLE * (HIGH / MIDDLE) ** ((v - 250) / 750);
const money = (p) => `$${p.toFixed(p < 10 ? 2 : 0)}`;
const lends = (p) => `$${Math.round(100 * p * 0.9).toLocaleString('en-US')}`;
function showLoans() {
  const price = priceAt(Number(dial.value));
  const [plain, guarded] = [lends(price), lends(Math.min(price, PROMISED))];
  $('#dial-price').textContent = money(price);
  $('#try-plain').textContent = plain;
  $('#try-guarded').textContent = guarded;
  dial.style.setProperty('--at', `${dial.value / 10}%`);
  dial.setAttribute('aria-valuetext', `${money(price)}. The market pool lends ${plain}, the Standby pool ${guarded}.`);
}
let touched = false;
dial.addEventListener('input', () => { touched = true; showLoans(); });
showLoans();
// Show the attack once, when it comes into view; after that the price is the visitor's.
new IntersectionObserver(([entry], observer) => {
  if (!entry.isIntersecting) return;
  observer.disconnect();
  if (touched) return;
  if (still) { dial.value = 1000; showLoans(); return; }
  let started;
  const tick = (time) => {
    if (touched) return;
    started ??= time;
    const t = Math.min(1, (time - started) / 1800);
    dial.value = 250 + 750 * (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);
    showLoans();
    if (t < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}, { threshold: 1 }).observe(dial);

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
  document.documentElement.style.scrollBehavior = 'auto';
  scrollTo(0, app ? 0 : homeScroll);
  document.documentElement.style.scrollBehavior = '';
  loadApp().then((m) => (app ? m.start() : m.stop())).catch(() => {
    $('#wall-summary').textContent = 'The app could not be loaded. Check your connection and reload the page.';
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
for (const link of document.querySelectorAll('a[href="#"], a[href="#app"]')) {
  link.addEventListener('click', (event) => {
    event.preventDefault();
    const hash = link.getAttribute('href');
    if (hash === '#' && !$('#home').hidden) return scrollTo(0, 0);
    history.pushState(null, '', hash === '#' ? location.pathname : hash);
    route();
  });
}
addEventListener('popstate', route);

if (location.hash === '#app') show('app');
else (window.requestIdleCallback ?? setTimeout)(() => loadApp().catch(() => {}), { timeout: 3000 });
