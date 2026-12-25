// The explaining picture: 100 rods, 1,000 bonds each, as tall as the price their buyer promised.
// It eases from one state to the next and stops drawing once it is there.
const COUNT = 100;
const PRICES = Array.from({ length: COUNT }, (_, i) => (i < 50 ? 0.99 : i < 80 ? 0.97 : 0.95));
const [CALM, PEAK] = [0.99, 106];

/** Height of a price, 0 to 1: stretched among the buyers' prices, logarithmic above them. */
const height = (p) => p < CALM
  ? Math.max(0.04, 0.56 - (CALM - p) * 2.6)
  : 0.56 + 0.36 * (Math.log(p / CALM) / Math.log(PEAK / CALM));

export function book(canvas, { still = false } = {}) {
  const c = canvas.getContext('2d');
  const style = getComputedStyle(canvas);
  const [ink, hot, ground] = ['--rod', '--hot', '--ground'].map((v) => style.getPropertyValue(v).trim());
  let [w, h, frame, last] = [0, 0, 0, 0];
  const now = { rods: PRICES.map(() => 0), alpha: PRICES.map(() => 1), hot: PRICES.map(() => 0), market: 0.565, level: 0.52, showMarket: 0, showLevel: 0 };
  let goal = { ...now };
  let words = {};

  function set({ market = 1, level = null, labels = {}, leaving = false, spent = 0, showMarket = true }, instantly = false) {
    goal = {
      rods: PRICES.map(height),
      alpha: PRICES.map((_, i) => (leaving && i >= 80 ? 0.28 : spent && i >= spent ? 0.4 : 1)),
      hot: PRICES.map((_, i) => (i < spent ? 1 : 0)),
      market: height(market),
      level: level ? height(level) : now.level,
      showMarket: showMarket ? 1 : 0,
      showLevel: level ? 1 : 0,
    };
    words = labels;
    if (instantly) { now.market = goal.market; now.level = goal.level; }
    wake();
  }

  /** One step towards the goal. True while there is still some way to go. */
  function approach(share) {
    let far = 0;
    const move = (from, to, s = share) => {
      far = Math.max(far, Math.abs(to - from));
      return from + (to - from) * s;
    };
    for (const key of ['rods', 'alpha', 'hot']) {
      // Rods to the right follow a little later.
      now[key] = now[key].map((v, i) => move(v, goal[key][i], share * (1 - 0.6 * (i / COUNT))));
    }
    for (const key of ['market', 'level', 'showMarket', 'showLevel']) now[key] = move(now[key], goal[key]);
    return far > 0.0008;
  }

  function label(text, x, y, back, front) {
    c.font = '500 15px "Geist Variable", sans-serif';
    const wide = c.measureText(text).width + 20;
    const left = Math.min(x, w - wide);
    c.fillStyle = back;
    c.beginPath();
    c.roundRect(left, y - 15, wide, 30, 4);
    c.fill();
    c.fillStyle = front;
    c.textBaseline = 'middle';
    c.fillText(text, left + 10, y + 1);
  }

  function draw() {
    c.clearRect(0, 0, w, h);
    const floor = h - 34;
    const y = (share) => floor - share * floor;
    const step = w / COUNT;
    c.lineCap = 'round';
    c.lineWidth = Math.max(1.4, Math.min(3, step * 0.32));
    for (let i = 0; i < COUNT; i++) {
      const x = (i + 0.5) * step;
      c.globalAlpha = now.alpha[i];
      c.strokeStyle = now.hot[i] > 0.5 ? hot : ink;
      c.beginPath();
      c.moveTo(x, floor);
      c.lineTo(x, y(now.rods[i]));
      c.stroke();
    }
    c.globalAlpha = 1;
    c.fillStyle = ink;
    c.font = '400 15px "Geist Variable", sans-serif';
    c.textBaseline = 'alphabetic';
    const names = w < 560 ? ['$0.99', '$0.97', '$0.95'] : ['50,000 at $0.99', '30,000 at $0.97', '20,000 at $0.95'];
    [0, 50, 80].forEach((from, i) => c.fillText(names[i], from * step + step * 0.3, h - 8));

    if (now.showLevel > 0.01) {
      c.globalAlpha = now.showLevel;
      c.strokeStyle = ink;
      c.lineWidth = 1.5;
      c.beginPath();
      c.moveTo(0, y(now.level));
      c.lineTo(w, y(now.level));
      c.stroke();
      if (words.level) label(words.level, 0, y(now.level), ink, ground);
    }
    if (now.showMarket > 0.01) {
      c.globalAlpha = now.showMarket;
      const [a, b] = [y(height(1)) - 8, y(now.market) - 8];
      c.strokeStyle = hot;
      c.lineWidth = 2.5;
      c.lineJoin = 'round';
      c.beginPath();
      c.moveTo(0, a);
      for (let x = 0; x < w * 0.44; x += 6) c.lineTo(x, a + Math.sin(x * 0.06) * 2 + Math.sin(x * 0.17) * 1.5);
      c.bezierCurveTo(w * 0.52, a, w * 0.5, b, w * 0.58, b);
      c.lineTo(w * 0.62, b);
      c.stroke();
      if (words.market) label(words.market, w * 0.62, b, hot, ground);
    }
    c.globalAlpha = 1;
  }

  let seen = false;
  function tick(time) {
    const share = 1 - Math.exp(-(Math.min(50, time - last) / 1000) * 6);
    last = time;
    const more = approach(share);
    draw();
    frame = more ? requestAnimationFrame(tick) : 0;
  }
  function wake() {
    if (!w || !seen) return;
    if (still) { approach(1); approach(1); approach(1); approach(1); approach(1); approach(1); draw(); return; }
    if (frame) return;
    last = performance.now();
    frame = requestAnimationFrame(tick);
  }
  new ResizeObserver(() => {
    const ratio = Math.min(devicePixelRatio, 2);
    [w, h] = [canvas.clientWidth, canvas.clientHeight];
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    draw();
    wake();
  }).observe(canvas);
  new IntersectionObserver(([entry]) => { seen ||= entry.isIntersecting; wake(); }, { threshold: 0.2 }).observe(canvas);
  document.fonts.ready.then(draw);
  return { set };
}
