// The opening picture: a field of buyers standing by, one rod each, all holding the same level,
// while the market's price runs over them and jumps. Plain 2D canvas; it rests when out of sight.
const ROWS = 15;
const TAU = Math.PI * 2;

export function field(canvas, { still = false } = {}) {
  const c = canvas.getContext('2d');
  let [w, h, frame, clock, last] = [0, 0, 0, 0, 0];
  let rows = [];
  const pointer = { x: -1e4, y: 0, force: 0, target: 0 };

  function resize() {
    const ratio = Math.min(devicePixelRatio, 2);
    [w, h] = [canvas.clientWidth, canvas.clientHeight];
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    const horizon = h * 0.52;
    rows = Array.from({ length: ROWS }, (_, i) => {
      const near = 1 / (1 + (ROWS - 1 - i) * 0.3); // 1 for the closest row
      const base = horizon + (h * 1.22 - horizon) * near;
      const tall = h * 0.43 * near;
      const shade = c.createLinearGradient(0, base - tall * 1.15, 0, base);
      const strength = 0.2 + 0.8 * near ** 0.8;
      shade.addColorStop(0, `rgb(255 255 255 / ${0.85 * strength})`);
      shade.addColorStop(0.25, `rgb(207 197 218 / ${0.46 * strength})`);
      shade.addColorStop(1, 'rgb(207 197 218 / 0)');
      return { near, base, tall, shade, gap: Math.max(w < 700 ? 34 : 46, w / 40) * near };
    });
  }

  /** The market at x: calm, then a jump every so often. It moves to the left like a ticker. */
  function market(x, size) {
    const at = x + clock * 70;
    const calm = Math.sin(at * 0.021) * 3 + Math.sin(at * 0.053 + 1) * 2 + Math.sin(at * 0.11) * 1.2;
    const every = Math.max(900, w * 0.85);
    const from = ((at - every * 0.62) % every + every) % every - every / 2;
    const jump = Math.exp(-Math.abs(from) / 15) + 0.22 * Math.exp(-(((from - 48) / 13) ** 2)) - 0.1 * Math.exp(-(((from + 44) / 16) ** 2));
    return calm + jump * size;
  }

  function line(row) {
    const level = row.base - row.tall - 12;
    c.beginPath();
    for (let x = -4; x <= w + 4; x += 3) c.lineTo(x, level - market(x, h * 0.3));
    c.strokeStyle = '#ff8fa3';
    c.lineWidth = 2;
    c.lineJoin = 'round';
    c.stroke();
  }

  function draw() {
    c.clearRect(0, 0, w, h);
    rows.forEach((row, i) => {
      const { near, base, tall, shade, gap } = row;
      const half = Math.ceil(w / 2 / gap) + 1;
      const shift = i % 2 ? gap / 2 : 0;
      c.beginPath();
      const tips = new Path2D();
      const dot = Math.max(1, 2.2 * near);
      for (let k = -half; k <= half; k++) {
        const x = w / 2 + k * gap + shift;
        const wave = Math.sin(k * 0.34 + clock * 0.6 + i * 0.5) * 0.025 + Math.sin(k * 0.13 - clock * 0.35 + i * 0.3) * 0.035;
        const away = ((x - pointer.x) / (w * 0.09)) ** 2 + ((base - tall - pointer.y) / (h * 0.16)) ** 2;
        const top = base - tall * (1 + wave + 0.16 * pointer.force * Math.exp(-away));
        c.moveTo(x, base);
        c.lineTo(x, top);
        tips.moveTo(x + dot, top);
        tips.arc(x, top, dot, 0, TAU);
      }
      c.strokeStyle = shade;
      c.lineWidth = Math.max(0.6, 1.5 * near);
      c.stroke();
      c.fillStyle = `rgb(255 255 255 / ${0.15 + 0.85 * near})`;
      c.fill(tips);
      if (i === ROWS - 5) line(row);
    });
  }

  function tick(now) {
    clock += Math.min(0.05, (now - last) / 1000);
    last = now;
    pointer.force += (pointer.target - pointer.force) * 0.07;
    draw();
    frame = requestAnimationFrame(tick);
  }
  const play = (on) => {
    cancelAnimationFrame(frame);
    if (!on || still) return;
    last = performance.now();
    frame = requestAnimationFrame(tick);
  };

  new ResizeObserver(() => { resize(); draw(); }).observe(canvas);
  new IntersectionObserver(([entry]) => play(entry.isIntersecting)).observe(canvas);
  canvas.parentElement.addEventListener('pointermove', (event) => {
    if (event.pointerType === 'touch') return;
    const box = canvas.getBoundingClientRect();
    [pointer.x, pointer.y, pointer.target] = [event.clientX - box.left, event.clientY - box.top, 1];
  }, { passive: true });
  canvas.parentElement.addEventListener('pointerleave', () => { pointer.target = 0; });
}
