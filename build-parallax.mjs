import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const SRC = 'src-images';
const OUT = 'assets/parallax';
const HTML = 'index.html';

// Все координаты ниже заданы в системе 2576×1449
const STAGE = { w: 2576, h: 1449, maxCss: 1400 };
const WHITE = 250;    // всё светлее считается фоном
const MIN_ALPHA = 4;  // порог видимого пикселя при обрезке
const PAD = 8;        // запас вокруг обрезки, px

// Непрозрачные корпуса: сквозь них не должна просвечивать сетка платформы
const box = (dx, dy) =>
  [[712,862],[738,851],[766,862],[966,972],[984,992],[984,1100],[966,1116],
   [760,1236],[738,1241],[716,1236],[512,1116],[494,1100],[494,992],[512,972]]
    .map(([x, y]) => [x + dx, y + dy]);

const cube = [[1252,406],[1325,406],[1540,530],[1584,603],[1584,855],[1556,905],
  [1325,1040],[1252,1040],[1020,905],[992,855],[992,603],[1035,530]];

// anchor: точка на исходнике, at: куда она попадает на сцене
// depth: глубина слоя (минус дальше, плюс ближе)
const LAYERS = [
  { name: 'floor', file: 'Gemini_Generated_Image_f60347f29a5e1fdf.png', alt: '',
    depth: -0.06, scale: 1.15, anchor: [1288, 707], at: [1288, 725] },
  { name: 'machine', file: 'Gemini_Generated_Image_36bb6d66337237bd.png',
    alt: 'Центральный модуль, соединённый кабелями с тремя блоками',
    depth: 0.05, scale: 0.667, anchor: [1430, 874], at: [1288, 725],
    solid: [cube, box(0, 0), box(1097, 0), box(1097, -633)] },
  { name: 'particles', file: 'Gemini_Generated_Image_273cfc4494dc2836.png', alt: '',
    depth: 0.2, scale: 1, anchor: [1288, 724], at: [1288, 724] },
];

async function solidMask(polygons, W, H) {
  const shapes = polygons
    .map((p) => `<polygon points="${p.map((q) => q.join(',')).join(' ')}" fill="#fff"/>`)
    .join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"
    viewBox="0 0 ${STAGE.w} ${(H * STAGE.w) / W}">
    <rect width="100%" height="100%" fill="#000"/>${shapes}</svg>`;
  return sharp(Buffer.from(svg))
    .removeAlpha().blur(1.5).extractChannel(0).raw().toBuffer();
}

// Белый → альфа. На белом фоне результат выглядит почти как оригинал
function whiteToAlpha(px, mask) {
  for (let i = 0, p = 0; p < px.length; i++, p += 4) {
    const min = Math.min(px[p], px[p + 1], px[p + 2]);
    const key = Math.max(0, (WHITE - min) / WHITE);
    const a = key + (1 - key) * (mask ? mask[i] / 255 : 0);
    for (let c = 0; c < 3; c++) {
      const v = a > 0 ? (px[p + c] - WHITE * (1 - a)) / a : 0;
      px[p + c] = Math.max(0, Math.min(255, Math.round(v)));
    }
    px[p + 3] = Math.round(a * 255);
  }
}

// Границы видимой части; одиночные шумовые пиксели игнорируются
function alphaBounds(px, W, H) {
  const cols = new Uint32Array(W);
  const rows = new Uint32Array(H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (px[(y * W + x) * 4 + 3] >= MIN_ALPHA) { cols[x]++; rows[y]++; }
    }
  }
  const visible = (n) => n >= 4;
  const x0 = cols.findIndex(visible);
  const y0 = rows.findIndex(visible);
  if (x0 < 0 || y0 < 0) throw new Error('Изображение полностью прозрачное');
  const left = Math.max(0, x0 - PAD);
  const top = Math.max(0, y0 - PAD);
  const right = Math.min(W, cols.findLastIndex(visible) + 1 + PAD);
  const bottom = Math.min(H, rows.findLastIndex(visible) + 1 + PAD);
  return { left, top, width: right - left, height: bottom - top };
}

async function buildLayer(layer) {
  const file = path.join(SRC, layer.file);
  const { isOpaque } = await sharp(file).stats();
  const { data, info } = await sharp(file)
    .toColourspace('srgb').ensureAlpha().raw()
    .toBuffer({ resolveWithObject: true });
  const { width: W, height: H } = info;

  if (isOpaque) {
    whiteToAlpha(data, layer.solid && (await solidMask(layer.solid, W, H)));
  }

  const crop = alphaBounds(data, W, H);
  const k = STAGE.w / W;
  const pct = (v, total) => +((v / total) * 100).toFixed(3);
  const left = pct(layer.at[0] + layer.scale * (crop.left * k - layer.anchor[0]), STAGE.w);
  const top = pct(layer.at[1] + layer.scale * (crop.top * k - layer.anchor[1]), STAGE.h);
  const width = pct(layer.scale * crop.width * k, STAGE.w);

  // Версии для обычных и retina-экранов
  const cssWidth = Math.round((STAGE.maxCss * width) / 100);
  const widths = [...new Set([cssWidth, cssWidth * 2].map((w) => Math.min(w, crop.width)))];
  for (const w of widths) {
    await sharp(data, { raw: { width: W, height: H, channels: 4 } })
      .extract(crop)
      .resize({ width: w })
      .webp({ quality: 90, alphaQuality: 100, smartSubsample: true, effort: 6 })
      .toFile(path.join(OUT, `${layer.name}-${w}.webp`));
  }

  console.log(
    `${layer.name}: ${W}×${H} → ${crop.width}×${crop.height}, ` +
    (isOpaque ? 'белый фон удалён' : 'использована исходная альфа'));

  const url = (w) => `${OUT}/${layer.name}-${w}.webp`;
  return `      <div class="parallax__layer" style="--d:${layer.depth}">
        <img src="${url(widths[0])}" srcset="${widths.map((w) => `${url(w)} ${w}w`).join(', ')}"
          sizes="(max-width: 1460px) ${Math.ceil(width * 0.96)}vw, ${cssWidth}px"
          width="${crop.width}" height="${crop.height}" alt="${layer.alt}" draggable="false"
          style="left:${left}%;top:${top}%;width:${width}%">
      </div>`;
}

await mkdir(OUT, { recursive: true });
const layers = [];
for (const layer of LAYERS) layers.push(await buildLayer(layer));

const html = await readFile(HTML, 'utf8');
const slot = /(<!-- parallax:start -->)[\s\S]*?(<!-- parallax:end -->)/;
if (!slot.test(html)) throw new Error(`В ${HTML} нет меток parallax:start / parallax:end`);
await writeFile(HTML, html.replace(slot, (_, a, b) => `${a}\n${layers.join('\n')}\n      ${b}`));
console.log(`Слои подключены в ${HTML}`);