/**
 * The house writers' header designs. Each writer has one (`style` in
 * src/data/personas.json), drawn in their accent colour on everything they
 * publish: article headers (article-header.ts), their page's banner and picture
 * (public/personas/<slug>.webp, <slug>-face.webp) and picture cards.
 *
 * A design is one drawing on an 800×800 canvas, clear at any size: `a` is the
 * accent, `w` a near-white. Add one here and the Studio offers it.
 */
const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const polar = (r: number, deg: number, cx = 400, cy = 400) => `${(cx + r * Math.cos((deg * Math.PI) / 180)).toFixed(1)} ${(cy + r * Math.sin((deg * Math.PI) / 180)).toFixed(1)}`;
const circle = (x: number, y: number, r: number, rest = '') => `<circle cx="${x}" cy="${y}" r="${r}" ${rest}/>`;
const path = (d: string, rest = '') => `<path d="${d}" ${rest}/>`;
const line = (c: string, w: number, more = '') => `fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" ${more}`;

type Draw = (a: string, w: string) => string;
export const DESIGNS: Record<string, { label: string; draw: Draw }> = {
    moon: { label: 'Crescent', draw: (a) => path('M520 130a290 290 0 1 0 0 540 230 230 0 1 1 0-540z', `fill="${a}"`) },
    pulse: {
        label: 'Heartbeat and pen (medicine, writing)',
        draw: (a, w) => circle(400, 400, 300, line(a, 10, 'opacity=".35"')) + path('M60 420H250l45-90 70 230 80-370 65 280 35-50H600', line(a, 24)) + path('M640 480l110-190 44 26-110 190-52 30z', `fill="${w}"`) + path('M300 640h330', line(w, 8, 'opacity=".5"')),
    },
    circuit: {
        label: 'Circuit',
        draw: (a, w) => `<rect x="270" y="270" width="260" height="260" rx="28" ${line(a, 20)}/><rect x="340" y="340" width="120" height="120" rx="14" fill="${w}" opacity=".9"/>` + [310, 400, 490].map((p) => path(`M${p} 270V150M${p} 530V650M270 ${p}H150M530 ${p}H650`, line(a, 12)) + circle(p, 134, 15, `fill="${a}"`) + circle(p, 666, 15, `fill="${a}"`) + circle(134, p, 15, `fill="${a}"`) + circle(666, p, 15, `fill="${a}"`)).join(''),
    },
    dunes: { label: 'Dunes and sun', draw: (a, w) => circle(520, 270, 110, `fill="${w}" opacity=".9"`) + path('M40 520C200 380 330 420 470 510S690 560 770 470V700H40z', `fill="${a}" opacity=".5"`) + path('M40 610C220 500 380 640 520 600s170-60 250-30V700H40z', `fill="${a}"`) },
    columns: { label: 'Rising columns', draw: (a, w) => range(5).map((i) => `<rect x="${130 + i * 112}" y="${560 - i * 90 + (i === 2 ? 50 : 0)}" width="72" height="${110 + i * 90 - (i === 2 ? 50 : 0)}" rx="8" fill="${a}" opacity="${0.45 + i * 0.13}"/>`).join('') + path('M150 470L280 400 390 440 510 280 640 150', line(w, 12)) + path('M90 690H710', line(w, 8, 'opacity=".5"')) },
    blocks: { label: 'Linked blocks', draw: (a, w) => [[200, 250], [400, 400], [600, 550]].map(([x, y], i) => path(`M${x} ${y! - 105}l92 52v106l-92 52-92-52V${y! - 53}z`, i === 1 ? `fill="${a}"` : line(a, 16)) + path(`M${x! - 92} ${y! - 53}l92 53 92-53M${x} ${y}v105`, line(i === 1 ? w : a, 8, 'opacity=".7"'))).join('') },
    petals: { label: 'Flower losing petals', draw: (a, w) => range(8).filter((i) => i !== 1).map((i) => `<ellipse cx="400" cy="210" rx="62" ry="130" transform="rotate(${i * 45} 400 340)" fill="${a}" opacity="${0.5 + (i % 3) * 0.17}"/>`).join('') + circle(400, 340, 48, `fill="${w}"`) + `<ellipse cx="610" cy="640" rx="40" ry="86" transform="rotate(62 610 640)" fill="${a}" opacity=".8"/>` },
    ripples: { label: 'Calm ripples', draw: (a, w) => [70, 140, 210, 280, 350].map((r, i) => `<ellipse cx="400" cy="460" rx="${r}" ry="${r * 0.42}" ${line(a, 14 - i * 2, `opacity="${1 - i * 0.17}"`)}/>`).join('') + path('M400 130c48 74 72 112 72 150a72 72 0 0 1-144 0c0-38 24-76 72-150z', `fill="${w}" opacity=".92"`) },
    threads: { label: 'Two threads', draw: (a, w) => path('M60 300C200 100 300 620 420 400S620 220 740 480', line(a, 20)) + path('M60 500C200 700 300 180 420 400S620 580 740 320', line(w, 12, 'opacity=".85"')) + circle(420, 400, 24, `fill="${a}"`) },
    circles: { label: 'Overlapping circles', draw: (a, w) => circle(310, 330, 170, `fill="${a}" opacity=".6"`) + circle(490, 330, 170, `fill="${a}" opacity=".85"`) + circle(400, 490, 170, line(w, 12)) },
    dialogue: { label: 'Two voices', draw: (a, w) => path('M130 170h360a50 50 0 0 1 50 50v150a50 50 0 0 1-50 50H270l-90 80v-80h-50a50 50 0 0 1-50-50V220a50 50 0 0 1 50-50z', `fill="${a}"`) + path('M380 480v40a50 50 0 0 0 50 50h140l84 74v-74h16a50 50 0 0 0 50-50V390a50 50 0 0 0-50-50h-60', line(w, 14)) + [210, 310, 410].map((x) => circle(x, 295, 20, `fill="${w}"`)).join('') },
    paths: { label: 'A fork in the road', draw: (a, w) => path('M400 720V470C400 340 210 350 190 130', line(a, 30)) + path('M400 470C400 340 590 350 610 130', line(w, 16, 'stroke-dasharray="2 38"')) + circle(400, 470, 34, `fill="${a}"`) + circle(190, 120, 26, `fill="${w}"`) },
    night: { label: 'Night and sleep', draw: (a, w) => path('M470 110a190 190 0 1 0 150 300 160 160 0 1 1-150-300z', `fill="${w}" opacity=".92"`) + [540, 610, 680].map((y, i) => path(`M90 ${y}c78-50 156-50 233 0s155 50 233 0 116-38 155-20`, line(a, 18 - i * 4, `opacity="${1 - i * 0.25}"`))).join('') + [[220, 170], [640, 160], [170, 340]].map(([x, y]) => circle(x!, y!, 9, `fill="${a}"`)).join('') },
    geometry: { label: 'Geometric star', draw: (a, w) => [0, 22.5, 45, 67.5].map((d, i) => `<rect x="200" y="200" width="400" height="400" transform="rotate(${d} 400 400)" ${line(i % 2 ? w : a, i % 2 ? 6 : 14, i % 2 ? 'opacity=".6"' : '')}/>`).join('') + path(`M${range(16).map((i) => polar(i % 2 ? 70 : 150, i * 22.5)).join('L')}z`, `fill="${a}"`) },
    mend: { label: 'Mended bowl', draw: (a, w) => path('M130 320h540c0 190-110 320-270 320S130 510 130 320z', `fill="${w}" opacity=".16"`) + path('M130 320h540c0 190-110 320-270 320S130 510 130 320z', line(w, 12, 'opacity=".8"')) + path('M330 320l50 90-60 70 70 60 0 100M380 410l130 30 70-60', line(a, 18)) },
    compass: { label: 'Compass', draw: (a, w) => circle(400, 400, 280, line(w, 10, 'opacity=".6"')) + range(24).map((i) => path(`M${polar(250, i * 15)}L${polar(i % 6 ? 266 : 226, i * 15)}`, line(w, 8, 'opacity=".6"'))).join('') + path('M400 170l58 230H342z', `fill="${a}"`) + path('M400 630l58-230H342z', `fill="${w}" opacity=".85"`) + circle(400, 400, 20, `fill="${a}"`) },
    doors: { label: 'An open door', draw: (a, w) => path('M220 690V300a180 180 0 0 1 360 0v390', line(a, 20)) + path('M400 690V200c-70 20-110 60-110 120v330z', `fill="${a}" opacity=".85"`) + path('M430 690l210 0M430 690L560 330', line(w, 8, 'opacity=".5"')) + path('M120 690h560', line(w, 10)) + circle(368, 470, 13, `fill="${w}"`) },
    coins: { label: 'Coins', draw: (a, w) => range(4).map((i) => `<ellipse cx="320" cy="${600 - i * 70}" rx="190" ry="62" fill="${a}" opacity="${0.55 + i * 0.15}"/><ellipse cx="320" cy="${590 - i * 70}" rx="190" ry="62" ${line(w, 5, 'opacity=".45"')}/>`).join('') + circle(540, 260, 110, line(w, 16)) + path('M540 200v120M505 260h70', line(a, 16)) },
    vinyl: { label: 'Record', draw: (a, w) => circle(380, 420, 280, `fill="#07080a" stroke="${a}" stroke-width="14"`) + [230, 190, 150].map((r) => circle(380, 420, r, line(w, 3, 'opacity=".35"'))).join('') + circle(380, 420, 96, `fill="${a}"`) + circle(380, 420, 18, `fill="${w}"`) + path('M690 120L620 330 500 430', line(w, 16)) },
    orbits: { label: 'Orbits', draw: (a, w) => [0, 60, 120].map((d) => `<ellipse cx="400" cy="400" rx="310" ry="120" transform="rotate(${d - 20} 400 400)" ${line(d ? w : a, d ? 6 : 12, d ? 'opacity=".5"' : '')}/>`).join('') + circle(400, 400, 92, `fill="${a}"`) + circle(690, 294, 30, `fill="${w}"`) },
    pitch: { label: 'Playing field', draw: (a, w) => `<rect x="110" y="190" width="580" height="420" rx="14" ${line(a, 14)}/>` + path('M400 190v420M110 300h90v200h-90M690 300h-90v200h90', line(a, 10)) + circle(400, 400, 86, line(a, 10)) + path('M190 560C300 320 460 300 560 420', line(w, 10, 'stroke-dasharray="4 28"')) + circle(572, 436, 28, `fill="${w}"`) },
    leaves: { label: 'A growing branch', draw: (a, w) => path('M400 720C390 520 410 330 400 120', line(w, 12, 'opacity=".8"')) + [[620, 1], [520, -1], [420, 1], [320, -1], [220, 1]].map(([y, s]) => path(`M400 ${y}c${s! * 40}-110 ${s! * 130}-140 ${s! * 210}-130 ${s! * -10} 90-${s! > 0 ? 90 : -90} 150 ${s! * -210} 130z`, `fill="${a}" opacity="${0.55 + y! / 1400}"`)).join('') },
    flight: { label: 'Flight path', draw: (a, w) => path('M70 640C220 640 330 560 420 440S600 210 700 170', line(a, 12, 'stroke-dasharray="4 30"')) + `<g transform="translate(560 270) rotate(-38)">${path('M170 0c0 22-40 28-70 28L20 150h-50l42-122h-76l-34 46h-40l22-74-22-74h40l34 46h76l-42-122h50l80 122c30 0 70 6 70 28z', `fill="${w}"`)}</g>` + path('M70 700h660', line(a, 10, 'opacity=".6"')) },
    lantern: { label: 'Lantern', draw: (a, w) => circle(400, 430, 290, `fill="${a}" opacity=".16"`) + circle(400, 430, 200, `fill="${a}" opacity=".22"`) + path('M400 90v90M310 250c0-46 40-70 90-70s90 24 90 70M290 260h220l40 90-40 260H290l-40-260zM320 610l-20 60h200l-20-60', line(a, 16)) + path('M400 350c44 66 60 92 60 126a60 60 0 0 1-120 0c0-34 16-60 60-126z', `fill="${w}"`) },
    wind: { label: 'Wind', draw: (a, w) => path('M90 300h380a90 90 0 1 0-90-90', line(a, 24)) + path('M90 410h520a90 90 0 1 1-90 90', line(w, 16, 'opacity=".85"')) + path('M90 520h290a80 80 0 1 1-80 80', line(a, 18, 'opacity=".7"')) },
    arches: { label: 'Old city arches', draw: (a, w) => [[170, 0.55], [400, 1], [630, 0.55]].map(([x, o]) => path(`M${x! - 90} 690V400c0-70 50-90 90-150 40 60 90 80 90 150v290z`, `fill="${a}" opacity="${o}"`)).join('') + path('M345 690V470c0-34 30-48 55-80 25 32 55 46 55 80v220z', `fill="#0d0e11"`) + path('M60 690h680M60 200h680', line(w, 10, 'opacity=".7"')) + circle(400, 130, 26, `fill="${w}"`) },
};

export const accentOf = (c: string | undefined) => (/^#[0-9a-f]{6}$/i.test(c ?? '') ? c! : '#c8703f');
const mix = (c: string, to: number, by: number) => `#${[1, 3, 5].map((i) => Math.round(parseInt(c.slice(i, i + 2), 16) * (1 - by) + to * by).toString(16).padStart(2, '0')).join('')}`;
const light = (c: string) => [1, 3, 5].reduce((n, i, k) => n + parseInt(c.slice(i, i + 2), 16) * [0.3, 0.59, 0.11][k]!, 0);
/** The accent as drawn on the dark background: a navy or charcoal one is lifted until it can be seen. */
export function shown(accent: string | undefined): string {
    let c = accentOf(accent);
    while (light(c) < 105) c = mix(c, 255, 0.12);
    return c;
}
export function motif(style: string | undefined, accent: string | undefined, attrs = ''): string {
    const design = DESIGNS[style ?? ''] ?? DESIGNS.moon!;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800" ${attrs}>${design.draw(shown(accent), '#f4f1ec')}</svg>`;
}

const xe = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export interface Look { style?: string | undefined; accent?: string | undefined }
export const FONTS = '<link href="https://fonts.googleapis.com/css2?family=Amiri:wght@700&family=Cairo:wght@400;600;700&display=swap" rel="stylesheet">';
const frame = (w: number, h: number, css: string, body: string) => `<!DOCTYPE html><html dir="rtl" lang="ar"><head><meta charset="UTF-8">${FONTS}<style>*{margin:0;padding:0;box-sizing:border-box}body{position:relative;width:${w}px;height:${h}px;overflow:hidden;font-family:"Cairo",sans-serif;color:#f4f1ec}${css}</style></head><body>${body}</body></html>`;
const glow = (c: string, at: string) => `radial-gradient(ellipse 60% 90% at ${at}, ${c}66, transparent 65%),linear-gradient(135deg,#15171c,#0d0e11)`;

/** The banner of a writer's page, 1500×500. No words: the page has them, and phones crop it. */
export function bannerHtml(l: Look): string {
    const c = shown(l.accent);
    return frame(1500, 500, `body{background:${glow(c, '50% 50%')}}svg{position:absolute}.main{height:460px;top:20px;left:520px}.far{height:860px;opacity:.1;top:-180px}`,
        `${motif(l.style, l.accent, 'class="far" style="left:-250px"')}${motif(l.style, l.accent, 'class="far" style="right:-250px"')}${motif(l.style, l.accent, 'class="main"')}`);
}
/** A writer's picture, 256×256, shown in a circle. */
export function faceHtml(l: Look): string {
    return frame(256, 256, `body{background:${glow(shown(l.accent), '50% 30%')};display:grid;place-items:center}svg{width:178px}`, motif(l.style, l.accent));
}

export interface CardInput extends Look { title: string; points: string[]; author: string; kicker?: string | undefined; source?: string | undefined }
/** A picture card, 1080×1350: a title and a few facts, made to be shared. */
export function cardHtml(c: CardInput): string {
    const a = shown(c.accent);
    const long = c.points.join('').length + c.title.length;
    const size = long < 180 ? 44 : long < 300 ? 38 : long < 430 ? 33 : 29;
    return frame(1080, 1350,
        `body{background:${glow(a, '10% 5%')};padding:84px 84px 76px;display:flex;flex-direction:column}.art{position:absolute;left:56px;top:50px;width:220px}.kicker{color:${a};font-size:30px;font-weight:700;max-width:620px}h1{font-family:Amiri,serif;font-size:${c.title.length > 45 ? 68 : 82}px;line-height:1.4;margin:34px 0 0;padding-inline-end:${c.title.length > 45 ? 190 : 230}px}.points{flex:1;display:flex;flex-direction:column;justify-content:center;gap:${size * 0.75}px;font-size:${size}px;line-height:1.65;padding-block:30px}.points p{border-inline-start:7px solid ${a};padding-inline-start:28px}footer{display:flex;justify-content:space-between;gap:30px;align-items:end;font-size:26px;border-top:1px solid #ffffff2e;padding-top:26px}footer small{display:block;font-size:22px;color:#ffffffa6;max-width:640px}.brand{direction:ltr;font-weight:700}.brand span{color:${a}}`,
        `${motif(c.style, c.accent, 'class="art"')}${c.kicker ? `<p class="kicker">${xe(c.kicker)}</p>` : ''}<h1>${xe(c.title)}</h1><div class="points">${c.points.map((p) => `<p>${xe(p)}</p>`).join('')}</div><footer><div><b>${xe(c.author)}</b>${c.source ? `<small>المصدر: ${xe(c.source)}</small>` : ''}</div><div class="brand">elhellal<span>.com</span></div></footer>`);
}
