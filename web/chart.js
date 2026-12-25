// The live chart: the last seconds of the market's price and of the price the pool lends on, over
// the buyers. Each upright line is a promise to buy 1,000 bonds, as tall as the price promised.
const COUNT = 100;
const PRICES = Array.from({ length: COUNT }, (_, i) => (i < 50 ? 0.99 : i < 80 ? 0.97 : 0.95));
const EVERY = 1 / 40; // seconds between samples
const KEEP = 260;
const [BONE, FIRE, ASH] = ['#f3ece4', '#ff5c1a', '#bfb3a8'];

/** Height of a price, 0 to 1: stretched among the buyers' prices, logarithmic above them. */
const height = (p) => p < 0.99
  ? Math.max(0.03, 0.44 - (0.99 - p) * 2.3)
  : 0.44 + 0.47 * (Math.log(p / 0.99) / Math.log(106 / 0.99));

export function createChart(canvas, { promised, still, onFrame }) {
  const c = canvas.getContext('2d');
  let [w, h, frame, last, clock, due, grown] = [0, 0, 0, 0, 0, 0, still ? 1 : 0];
  let price = 1;
  let trace = new Array(KEEP).fill(1);
  const money = (p) => `$${p.toFixed(p < 10 ? 2 : 0)}`;

  function label(text, x, y, back) {
    c.font = '650 16px "Archivo Variable", sans-serif';
    const wide = c.measureText(text).width + 24;
    const left = Math.min(x, w - wide);
    c.fillStyle = back;
    c.beginPath();
    c.roundRect(left, y - 17, wide, 34, 17);
    c.fill();
    c.fillStyle = '#0c0a09';
    c.textBaseline = 'middle';
    c.fillText(text, left + 12, y + 1);
  }

  function draw() {
    c.clearRect(0, 0, w, h);
    const floor = h - 34;
    const y = (p) => floor - height(p) * floor;
    const small = w < 560;

    c.font = '500 15px "Archivo Variable", sans-serif';
    c.textBaseline = 'alphabetic';
    for (const p of [1, 10, 100]) {
      c.fillStyle = '#2c2520';
      c.fillRect(0, y(p), w, 1);
      c.fillStyle = ASH;
      c.fillText(`$${p}`, 0, y(p) - 8);
    }

    // The buyers
    const step = w / COUNT;
    const shade = c.createLinearGradient(0, y(0.99), 0, floor);
    shade.addColorStop(0, 'rgb(243 236 228 / 0.95)');
    shade.addColorStop(1, 'rgb(243 236 228 / 0.12)');
    c.strokeStyle = shade;
    c.lineCap = 'round';
    c.lineWidth = Math.max(1.3, step * 0.34);
    c.beginPath();
    for (let i = 0; i < COUNT; i++) {
      const up = Math.min(1, Math.max(0, grown * 1.8 - i / COUNT * 0.8));
      const x = (i + 0.5) * step;
      c.moveTo(x, floor);
      c.lineTo(x, floor - (floor - y(PRICES[i])) * (1 - (1 - up) ** 3));
    }
    c.stroke();
    c.fillStyle = ASH;
    const names = small ? ['$0.99', '$0.97', '$0.95'] : ['50,000 bonds at $0.99', '30,000 at $0.97', '20,000 at $0.95'];
    [0, 50, 80].forEach((from, i) => c.fillText(names[i], from * step, h - 8));

    // The two prices, newest on the right
    const end = w - (small ? 118 : 150);
    const gap = end / (KEEP - 3);
    const path = (of) => {
      const line = new Path2D();
      line.moveTo(end, y(of(price)));
      trace.forEach((p, i) => line.lineTo(end - (i + due / EVERY) * gap, y(of(p))));
      return line;
    };
    const pool = (p) => Math.min(p, promised);
    const air = path((p) => p);
    for (let i = KEEP - 1; i >= 0; i--) air.lineTo(end - (i + due / EVERY) * gap, y(pool(trace[i])));
    air.lineTo(end, y(pool(price)));
    const heat = c.createLinearGradient(0, y(106), 0, y(promised));
    heat.addColorStop(0, 'rgb(255 92 26 / 0.62)');
    heat.addColorStop(1, 'rgb(255 92 26 / 0.05)');
    c.fillStyle = heat;
    c.fill(air);
    c.lineJoin = 'round';
    c.strokeStyle = '#0c0a09'; // keeps the pool's line apart from the buyers
    c.lineWidth = 8;
    c.stroke(path(pool));
    c.strokeStyle = BONE;
    c.lineWidth = 3;
    c.stroke(path(pool));
    c.strokeStyle = FIRE;
    c.lineWidth = 4;
    c.stroke(path((p) => p));

    const [hot, calm] = [y(price), y(pool(price))];
    const glow = c.createRadialGradient(end, hot, 0, end, hot, 46);
    glow.addColorStop(0, 'rgb(255 92 26 / 0.7)');
    glow.addColorStop(1, 'rgb(255 92 26 / 0)');
    c.fillStyle = glow;
    c.fillRect(end - 46, hot - 46, 92, 92);
    c.fillStyle = '#ffb27d';
    c.beginPath();
    c.arc(end, hot, 8, 0, Math.PI * 2);
    c.fill();
    // One above the other when the prices are close, never overlapping
    const upper = Math.min(hot, (hot + calm) / 2 - 19);
    label(`Market ${money(price)}`, end + 16, upper, FIRE);
    label(`Pool $${pool(price).toFixed(2)}`, end + 16, Math.max(calm, upper + 38), BONE);
  }

  function tick(now) {
    frame = requestAnimationFrame(tick);
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    clock += dt;
    grown = Math.min(1, grown + dt / 1.4);
    onFrame(clock);
    for (due += dt; due >= EVERY; due -= EVERY) {
      trace.pop();
      // A real market is never quite still.
      trace.unshift(price * (1 + 0.004 * Math.sin(clock * 9) + 0.003 * Math.sin(clock * 23)));
    }
    draw();
  }

  new ResizeObserver(() => {
    const ratio = Math.min(devicePixelRatio, 2);
    [w, h] = [canvas.clientWidth, canvas.clientHeight];
    if (!w) return;
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    draw();
  }).observe(canvas);
  new IntersectionObserver((entries) => {
    cancelAnimationFrame(frame);
    if (still || !entries.at(-1).isIntersecting) return;
    last = performance.now();
    frame = requestAnimationFrame(tick);
  }, { threshold: 0.15 }).observe(canvas);
  document.fonts.ready.then(() => w && draw());

  return {
    set(value) {
      price = value;
      if (still) { trace = trace.map((_, i) => (i < KEEP * 0.45 ? price : 1)); if (w) draw(); }
    },
  };
}
