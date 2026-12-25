// Small, deterministic landscape prints. Shared by the cover and the deck.
const inks = [
  "f4dfa7 f57c50 c8c697 76afa2 3e8491 17586a 103947 65b8b3",
  "ffc697 fff2c2 e0a07e 988690 586884 344563 212b48 748a9d",
  "f5db9e fff5cf e9b66c 9ca35b 68925e 356957 183e3e a8c170",
  "ffdfa8 fc9052 c6c57a 82ad89 449285 226771 173d47 78c2b0",
  "e1ebdf fffbea abc8c9 85aebf 647e9f 495d7b 273c53 99cbd1",
  "e99175 ffdfaa c76356 a8494b 793d4d 502e40 301f33 cb6056",
  "e4d3b2 fff9d6 c39599 957893 635c81 414969 272e53 9994ad",
  "f6c88f ffefb9 d99356 b36b44 885537 534234 262f29 d7a057",
];
export function landscape(n) {
  let seed = 32 + n * 17;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const [sky, sun, haze, far, mid, near, dark, water] = inks[n % inks.length]
    .split(" ")
    .map((x) => "#" + x);
  const sx = n % 2 ? 148 : 270,
    sy = 93 + rand() * 24;
  let s = `<svg aria-hidden="true" viewBox="0 0 420 310" preserveAspectRatio="xMidYMid slice"><defs>
 <filter id="paper${n}"><feTurbulence type="fractalNoise" baseFrequency=".56" numOctaves="3" stitchTiles="stitch"/></filter>
 <path id="pine${n}" d="M0 0L-9 -1 -7 -3 -11 -3 -6 -9 -9 -9 -4 -16 -7 -15 -3 -22 -5 -22 0 -39 4 -22 3 -23 7 -14 4 -15 9 -7 6 -8 11 -2 6 -3 8 0Z"/>
 </defs><rect width="420" height="310" fill="${sky}"/>`;
  const path = (d, c, opacity = 1) =>
    (s += `<path d="${d}" fill="${c}" opacity="${opacity}"/>`);
  const stroke = (d, c, w = 1, opacity = 1) =>
    (s += `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" opacity="${opacity}"/>`);
  const pine = (x, y, k, col) =>
    (s += `<use href="#pine${n}" transform="translate(${x} ${y}) scale(${k * 0.72} ${k})" fill="${col}"/>`);
  s += `<circle cx="${sx}" cy="${sy}" r="55" fill="${sun}"/>`;
  for (let i = 0; i < 14; i++) {
    const x = rand() * 530 - 90,
      y = 35 + rand() * 94;
    path(`M${x} ${y}q23 -4 34 -3q18 -11 35 -4q22 -2 55 7z`, "#fff8df", 0.55);
  }
  for (let j = 0; j < 4; j++) {
    const x = 110 + rand() * 55 + (n % 2) * 108,
      y = 50 + rand() * 48;
    stroke(`M${x} ${y}q5 -1 9 4q1 -5 9 -7`, dark, 1.7);
  }
  for (const [layer, c] of [haze, far, mid, near].entries()) {
    let d = "M-5 310";
    const phase = rand() * 6;
    for (let x = -4; x < 430; x += 4) {
      const y =
        158 +
        layer * 21 -
        Math.abs(x - 210) * 0.28 +
        Math.sin(x / 34 + phase) * 19 +
        Math.sin(x / 12 + phase) * 4 +
        rand() * 4;
      d += `L${x} ${y.toFixed(1)}`;
      if (layer >= 2 && rand() > 0.3) pine(x, y + 6, 0.22 + rand() * 0.38, c);
    }
    path(d + "V310Z", c);
  }
  path("M-5 208 Q80 192 190 202 T430 200 V315H-5Z", water);
  for (let i = 0; i < 150; i++) {
    const x = rand() * 420,
      y = 203 + rand() * 100;
    stroke(
      `M${x} ${y}h${1 + rand() * 40}`,
      Math.abs(x - sx) < 30 + rand() * 35 ? "#fff3cb" : near,
      rand() * 2,
      0.45,
    );
  }
  path("M0 170L84 201 210 222 179 226 134 227 195 245 0 286Z", near);
  path("M420 187L340 202 290 215 357 221 230 259 420 292Z", near);
  for (let i = 0; i < 120; i++) {
    const dx = rand() * 135,
      x = rand() > 0.5 ? dx : 420 - dx;
    pine(
      x,
      201 + dx * 0.16 + rand() * 7,
      ((145 - dx) / 72) * rand() + 0.18,
      near,
    );
  }
  path(
    "M0 222 Q72 242 106 262L202 301 180 310H0Z M420 215Q365 223 340 249L275 271 226 285 297 310H420Z",
    dark,
  );
  for (let i = 0; i < 74; i++) {
    const dx = rand() * 130,
      x = rand() > 0.5 ? dx : 420 - dx;
    pine(
      x,
      241 + dx * 0.37 + rand() * 18,
      0.3 + ((138 - dx) / 39) * rand(),
      dark,
    );
  }
  for (let i = 0; i < 5; i++) {
    const x = 127 + i * 34,
      y = 251 + rand() * 20;
    path(`M${x} ${y}l6 -5 11 -2 7 7z`, near);
    stroke(`M${x - 8} ${y + 2}h41`, sky, 1.5, 0.7);
  }
  return (
    s +
    `<rect width="420" height="310" filter="url(#paper${n})" opacity=".23" style="mix-blend-mode:multiply"/></svg>`
  );
}
