const path = require("path");
const { createCanvas, GlobalFonts, loadImage, Path2D } = require("@napi-rs/canvas");
const QRCode = require("qrcode");

const ASSETS = path.join(__dirname, "..", "assets");
for (const file of ["Fraunces-SemiBold", "Gelasio-Bold", "IBMPlexSans-Regular", "IBMPlexSans-Medium"]) {
  if (!GlobalFonts.registerFromPath(path.join(ASSETS, "fonts", `${file}.ttf`)))
    throw new Error(`The font ${file} is missing.`);
}
const LOGO = path.join(ASSETS, "logo.webp");

/** Outlines of rock layers, from top to bottom, in a box of 1440 by 160. */
const STRATA = [
  "M0 34C180 4 330 70 560 46S960 0 1200 30 1380 50 1440 54V160H0Z",
  "M0 62C200 36 340 98 600 74S980 34 1210 60 1390 78 1440 82V160H0Z",
  "M0 84C210 66 380 116 620 98S1010 62 1230 86 1390 102 1440 105V160H0Z",
  "M0 118C230 96 420 138 660 124S1040 92 1240 116 1390 132 1440 135V160H0Z",
];

// Certificates are drawn in tenths of a millimetre: A4 is 2970 by 2100.
const LONG_SIDE = 2970;
const SHORT_SIDE = 2100;

const DARK = "#07171a";
const TEAL = "#0f6b63";
const GOLD = "#c59d3a";
const INK = "#33484b";
const PAPER = "#fbfaf8";
// Gelasio also has letters such as ŋ and ɔ, which the others lack.
const SERIF = "Fraunces, Gelasio, 'IBM Plex Sans'";
const GELASIO = "Gelasio, 'IBM Plex Sans'";
const SANS = "'IBM Plex Sans', Gelasio";

/* ---- texts ---- */
function wrap(ctx, text, width) {
  const lines = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.trim().split(/\s+/)) {
      const longer = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(longer).width > width) {
        lines.push(line);
        line = word;
      } else line = longer;
    }
    lines.push(line);
  }
  return lines;
}

/** Makes a text smaller until it fits the width and the number of lines. */
function fit(ctx, { text, size, font, lines: most = 1 }, width) {
  for (let current = size; ; current *= 0.95) {
    ctx.font = font(current);
    const lines = wrap(ctx, text, width);
    const fits = lines.length <= most && lines.every((line) => ctx.measureText(line).width <= width);
    if (fits || current < size * 0.3) return { lines, size: current };
  }
}

const serif = (size) => `600 ${size}px ${SERIF}`;
const sans = (size) => `400 ${size}px ${SANS}`;
const sansBold = (size) => `500 ${size}px ${SANS}`;
const gelasio = (size) => `700 ${size}px ${GELASIO}`;

/** Draws a text from its top edge down; returns the bottom edge. */
function write(ctx, block, { x, y, width, align = "center" }) {
  const { lines, size } = fit(ctx, block, width);
  const leading = size * (block.leading ?? 1.25);
  ctx.font = block.font(size);
  ctx.fillStyle = block.color;
  ctx.textAlign = align;
  ctx.textBaseline = "alphabetic";
  lines.forEach((line, index) => ctx.fillText(line, x, y + leading * index + (leading + size * 0.68) / 2));
  return y + leading * lines.length;
}

/** Spreads the texts over the height of an area, smaller if there are many. */
function writeAll(ctx, blocks, { x, y, width, height, align }) {
  const shown = blocks.filter((block) => block.rule || block.text);
  const measure = (scale) =>
    shown.map((block) => {
      if (block.rule) return { ...block, gap: block.gap * scale, height: 6 };
      const scaled = { ...block, size: block.size * scale, gap: block.gap * scale };
      const { lines, size } = fit(ctx, scaled, width);
      return { ...scaled, height: lines.length * size * (block.leading ?? 1.25) };
    });
  const total = (sized) =>
    sized.reduce((sum, block, index) => sum + block.height + (index ? block.gap : 0), 0);
  let scale = 1;
  let sized = measure(scale);
  while (total(sized) > height && scale > 0.4) sized = measure((scale *= 0.96));

  let top = y + (height - total(sized)) / 2;
  sized.forEach((block, index) => {
    if (index) top += block.gap;
    if (block.rule) {
      ctx.fillStyle = GOLD;
      ctx.fillRect(align === "center" ? x - block.rule / 2 : x, top, block.rule, 6);
    } else write(ctx, block, { x, y: top, width, align });
    top += block.height;
  });
}

const statement = ({ title, intro, name, body, event, details }) => [
  { text: title, font: serif, size: 138, color: DARK, gap: 0, lines: 2, leading: 1.12 },
  { text: intro, font: sans, size: 50, color: INK, gap: 46, lines: 2 },
  { text: name, font: serif, size: 176, color: TEAL, gap: 30, lines: 2, leading: 1.14 },
  { rule: 420, gap: 30 },
  { text: body, font: sans, size: 50, color: INK, gap: 40, lines: 4, leading: 1.42 },
  { text: event, font: serif, size: 82, color: DARK, gap: 26, lines: 2, leading: 1.2 },
  { text: details, font: sansBold, size: 46, color: INK, gap: 16, lines: 2, leading: 1.35 },
];

/* ---- ornaments ---- */
/** Gives the memory of a canvas back at once: the free server has very little. */
function release(canvas) {
  canvas.width = 1;
  canvas.height = 1;
}
const offscreen = (width, height) => createCanvas(Math.ceil(width), Math.ceil(height));

/** The sheet structure of clay minerals, as on the website. "fade" may return
 *  a gradient: only where it is opaque the lattice is visible. */
function drawLattice(ctx, { x, y, width, height, size, color, alpha, fade }) {
  const pixels = ctx.getTransform().a;
  const layer = offscreen(width * pixels, height * pixels);
  const inner = layer.getContext("2d");
  inner.scale(pixels, pixels);
  inner.save();
  inner.rotate((12 * Math.PI) / 180);
  inner.scale(size, size);
  inner.lineWidth = 1.2;
  const reach = (width + height) / size;
  const dot = (cx, cy, radius) => {
    inner.beginPath();
    inner.arc(cx, cy, radius, 0, 2 * Math.PI);
    inner.fill();
  };
  for (let column = -1; column * 69.28 < reach; column++) {
    for (let row = -Math.ceil(reach / 240); row * 120 < reach; row++) {
      inner.save();
      inner.translate(column * 69.28, row * 120);
      inner.strokeStyle = color;
      inner.stroke(new Path2D("M34.64 0V20L69.28 40V80L34.64 100V120M34.64 20L0 40V80L34.64 100"));
      inner.fillStyle = color;
      for (const [cx, cy] of [
        [34.64, 20],
        [34.64, 100],
        [0, 40],
        [0, 80],
      ])
        dot(cx, cy, 4);
      inner.fillStyle = GOLD;
      for (const [cx, cy] of [
        [17.32, 30],
        [51.96, 30],
        [17.32, 90],
        [51.96, 90],
        [0, 60],
        [34.64, 0],
      ])
        dot(cx, cy, 2.4);
      inner.restore();
    }
  }
  inner.restore();
  if (fade) {
    inner.globalCompositeOperation = "destination-in";
    inner.fillStyle = fade(inner);
    inner.fillRect(0, 0, width, height);
  }
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.drawImage(layer, x, y, width, height);
  ctx.restore();
  release(layer);
}

function gradient(shape, stops) {
  stops.forEach(([offset, alpha]) => shape.addColorStop(offset, `rgba(0,0,0,${alpha})`));
  return shape;
}

function drawStrata(ctx, y, height) {
  ctx.save();
  ctx.translate(0, y);
  ctx.scale(LONG_SIDE / 1440, height / 160);
  [GOLD, TEAL, "#0f3b3d", DARK].forEach((color, index) => {
    ctx.fillStyle = color;
    ctx.fill(new Path2D(STRATA[index]));
  });
  ctx.restore();
}

function drawHexagon(ctx, x, y, radius, color) {
  ctx.beginPath();
  for (let corner = 0; corner < 6; corner++) {
    const angle = (Math.PI / 3) * corner - Math.PI / 2;
    ctx.lineTo(x + radius * Math.cos(angle), y + radius * Math.sin(angle));
  }
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

/** Places pictures side by side, each inside a box of the given height. */
function drawRow(ctx, images, { x, y, width, height, align }) {
  const gap = 80;
  let sizes = images.map((image) => {
    const scale = Math.min(height / image.height, (height * 2.2) / image.width);
    return [image.width * scale, image.height * scale];
  });
  const total = () => sizes.reduce((sum, [w]) => sum + w, 0) + gap * (images.length - 1);
  if (total() > width) sizes = sizes.map(([w, h]) => [(w * width) / total(), (h * width) / total()]);
  let left = align === "center" ? x - total() / 2 : align === "right" ? x - total() : x;
  images.forEach((image, index) => {
    const [w, h] = sizes[index];
    ctx.drawImage(image, left, y + (height - h) / 2, w, h);
    left += w + gap;
  });
}

const SIGNATURES_HEIGHT = 340;
function drawSignatories(ctx, people, { x, y, width, align }) {
  const column = Math.min(width / people.length, 860);
  const start = align === "center" ? x - (column * people.length) / 2 : x;
  people.forEach(({ name, role, picture }, index) => {
    const inner = column - 90;
    const left = start + column * index + (align === "center" ? 45 : 0);
    if (picture) {
      const scale = Math.min(165 / picture.height, (inner * 0.8) / picture.width);
      const [w, h] = [picture.width * scale, picture.height * scale];
      ctx.save();
      // Hides the white paper around a scanned signature.
      ctx.globalCompositeOperation = "multiply";
      ctx.drawImage(picture, align === "center" ? left + (inner - w) / 2 : left, y + 165 - h, w, h);
      ctx.restore();
    }
    ctx.fillStyle = "rgba(7,23,26,0.4)";
    ctx.fillRect(left, y + 176, inner, 3);
    const place = { x: align === "center" ? left + inner / 2 : left, width: inner, align };
    const bottom = write(
      ctx,
      { text: name, font: sansBold, size: 44, color: DARK },
      { ...place, y: y + 190 },
    );
    write(ctx, { text: role, font: sans, size: 36, color: INK, lines: 2 }, { ...place, y: bottom });
  });
}

/* ---- verification ---- */
/** A code that opens the official record, so that a forged name shows. */
function drawQr(ctx, link, x, y, size) {
  const { modules } = QRCode.create(link, { errorCorrectionLevel: "M" });
  const border = 3;
  const step = size / (modules.size + 2 * border);
  ctx.fillStyle = "#fff";
  ctx.fillRect(x, y, size, size);
  ctx.fillStyle = DARK;
  for (let row = 0; row < modules.size; row++) {
    for (let column = 0; column < modules.size; column++) {
      // Slightly larger, so that no white lines appear between the squares.
      if (modules.get(row, column))
        ctx.fillRect(x + (column + border) * step, y + (row + border) * step, step * 1.04, step * 1.04);
    }
  }
}

/** The QR code with the address and the personal code beside it. */
function drawCheck(ctx, { link, address, code }, { x, y, size, color }) {
  const lines = [
    ["Verify · Vérifier", sans, 0.12],
    [address, sans, 0.12],
    [code, sansBold, 0.17],
  ].map(([text, font, share]) => ({ text, font: font(size * share), height: size * share * 1.45 }));
  const widths = lines.map(({ text, font }) => {
    ctx.font = font;
    return ctx.measureText(text).width;
  });
  const gap = size * 0.1;
  const left = x - (size + gap + Math.max(...widths)) / 2;
  drawQr(ctx, link, left, y - size / 2, size);
  ctx.fillStyle = color;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  let top = y - lines.reduce((sum, { height }) => sum + height, 0) / 2;
  for (const { text, font, height } of lines) {
    ctx.font = font;
    ctx.fillText(text, left + size + gap, top + height / 2);
    top += height;
  }
}

/* ---- templates ---- */
/** Logos at the top, the statement in the middle and signatures below. */
function drawContent(ctx, texts, { logos, signatories }, area) {
  const { x, width, align } = area;
  let { y, height } = area;
  if (logos.length) {
    ctx.save();
    // Hides the white boxes of logos on the cream paper.
    ctx.globalCompositeOperation = "multiply";
    drawRow(ctx, logos, {
      x: align === "left" ? x + width : x,
      y,
      width,
      height: 210,
      align: align === "left" ? "right" : align,
    });
    ctx.restore();
    y += 250;
    height -= 250;
  }
  if (signatories.length) {
    height -= SIGNATURES_HEIGHT + 40;
    drawSignatories(ctx, signatories, { x, y: y + height + 40, width, align });
  }
  writeAll(ctx, statement(texts), { x, y, width, height, align });
}

const DESIGNS = {
  strata(ctx, texts, pictures) {
    const corner = { y: 0, width: 1100, height: 1000, size: 2.6, color: TEAL, alpha: 0.32 };
    drawLattice(ctx, {
      ...corner,
      x: 0,
      fade: (c) =>
        gradient(c.createRadialGradient(0, 0, 0, 0, 0, 900), [
          [0, 1],
          [1, 0],
        ]),
    });
    drawLattice(ctx, {
      ...corner,
      x: LONG_SIDE - 1100,
      fade: (c) =>
        gradient(c.createRadialGradient(1100, 0, 0, 1100, 0, 900), [
          [0, 1],
          [1, 0],
        ]),
    });
    drawStrata(ctx, SHORT_SIDE - 400, 200);
    ctx.fillStyle = DARK;
    ctx.fillRect(0, SHORT_SIDE - 202, LONG_SIDE, 202);
    drawContent(
      ctx,
      texts,
      { ...pictures, logos: [pictures.logo, ...pictures.logos] },
      { x: LONG_SIDE / 2, y: 110, width: 2350, height: SHORT_SIDE - 110 - 400, align: "center" },
    );
    drawCheck(ctx, texts, { x: LONG_SIDE / 2, y: SHORT_SIDE - 130, size: 210, color: PAPER });
  },

  lattice(ctx, texts, pictures) {
    const panel = 780;
    ctx.fillStyle = DARK;
    ctx.fillRect(0, 0, panel, SHORT_SIDE);
    drawLattice(ctx, {
      x: 0,
      y: 0,
      width: panel,
      height: SHORT_SIDE,
      size: 3,
      color: "#8fc7bf",
      alpha: 0.6,
      fade: (c) =>
        gradient(c.createLinearGradient(0, 500, 0, SHORT_SIDE), [
          [0, 0],
          [0.45, 1],
          [0.72, 0.9],
          [0.8, 0],
        ]),
    });
    ctx.fillStyle = GOLD;
    ctx.fillRect(panel, 0, 14, SHORT_SIDE);
    drawRow(ctx, [pictures.logo], { x: panel / 2, y: 170, width: 420, height: 330, align: "center" });
    write(
      ctx,
      { text: texts.brand, font: serif, size: 92, color: PAPER },
      { x: panel / 2, y: 530, width: panel - 140 },
    );
    drawContent(ctx, texts, pictures, {
      x: panel + 180,
      y: 130,
      width: LONG_SIDE - panel - 330,
      height: SHORT_SIDE - 260,
      align: "left",
    });
    drawCheck(ctx, texts, { x: panel / 2, y: SHORT_SIDE - 230, size: 230, color: PAPER });
  },

  classic(ctx, texts, pictures) {
    drawLattice(ctx, {
      x: 0,
      y: 0,
      width: LONG_SIDE,
      height: SHORT_SIDE,
      size: 3.4,
      color: TEAL,
      alpha: 0.1,
      fade: (c) =>
        gradient(c.createRadialGradient(1485, 1050, 300, 1485, 1050, 1500), [
          [0, 0.35],
          [1, 1],
        ]),
    });
    ctx.strokeStyle = TEAL;
    ctx.lineWidth = 16;
    ctx.strokeRect(78, 78, LONG_SIDE - 156, SHORT_SIDE - 156);
    ctx.strokeStyle = GOLD;
    ctx.lineWidth = 5;
    ctx.strokeRect(116, 116, LONG_SIDE - 232, SHORT_SIDE - 232);
    for (const x of [116, LONG_SIDE - 116]) {
      for (const y of [116, SHORT_SIDE - 116]) {
        drawHexagon(ctx, x, y, 84, PAPER);
        drawHexagon(ctx, x, y, 66, TEAL);
        drawHexagon(ctx, x, y, 46, PAPER);
        drawHexagon(ctx, x, y, 30, GOLD);
      }
    }
    drawContent(
      ctx,
      texts,
      { ...pictures, logos: [pictures.logo, ...pictures.logos] },
      { x: LONG_SIDE / 2, y: 185, width: 2300, height: SHORT_SIDE - 185 - 385, align: "center" },
    );
    drawCheck(ctx, texts, { x: LONG_SIDE / 2, y: SHORT_SIDE - 260, size: 210, color: INK });
  },

  /** An uploaded design: only the name and the QR code are added. */
  picture(ctx, texts, { background }, design, { width, height }) {
    if (!background) return;
    ctx.drawImage(background, 0, 0, width, height);
    const print = (text, { x, y, size }, font) => {
      const left = (width * x) / 100;
      // Long names stay clear of a frame around the edge.
      const room = Math.max(200, 1.68 * Math.min(left, width - left));
      const block = { text, font, size: size * 10, color: design.color, leading: 1 };
      write(ctx, block, { x: left, y: (height * y) / 100 - fit(ctx, block, room).size / 2, width: room });
    };
    const isGelasio = design.font === "gelasio";
    ctx.letterSpacing = isGelasio ? "0.04em" : "0px";
    print(texts.name, design.name, isGelasio ? gelasio : serif);
    ctx.letterSpacing = "0px";
    const { x, y, size } = design.code;
    drawCheck(ctx, texts, {
      x: (width * x) / 100,
      y: (height * y) / 100,
      size: size * 10,
      color: design.color,
    });
  },
};

/** Uploaded designs keep their shape; the others are A4 on its side. */
function sheetFor(design, background) {
  const ratio =
    design.template === "picture" && background
      ? background.width / background.height
      : LONG_SIDE / SHORT_SIDE;
  return ratio >= 1
    ? { width: LONG_SIDE, height: LONG_SIDE / ratio }
    : { width: LONG_SIDE * ratio, height: LONG_SIDE };
}

/**
 * Resolves to { canvas, width, height }, with the sheet's size in millimetres.
 * "texts" are in one language; see certificateTexts. "read" gives the file of an
 * uploaded picture. Rejects when one is missing, so that nobody receives a
 * certificate without its signature.
 */
async function drawCertificate(design, texts, longSide, read) {
  const isPicture = design.template === "picture";
  const load = async (name) => (name ? loadImage(await read(name)) : null);
  const people = isPicture ? [] : texts.signatories;
  const [logo, background, logos, signatures] = await Promise.all([
    loadImage(LOGO),
    isPicture ? load(design.background) : null,
    Promise.all((isPicture ? [] : design.logos).map(load)),
    Promise.all(people.map(({ image }) => load(image))),
  ]);
  const signatories = people
    .map((person, index) => ({ ...person, picture: signatures[index] }))
    .filter(({ name, role, picture }) => name || role || picture);

  const sheet = sheetFor(design, background);
  const scale = longSide / LONG_SIDE;
  const canvas = createCanvas(Math.round(sheet.width * scale), Math.round(sheet.height * scale));
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  // Whole pixels, so that no thin line of paper shows at the edges.
  ctx.scale(canvas.width / sheet.width, canvas.height / sheet.height);
  ctx.fillStyle = isPicture ? "#fff" : PAPER;
  ctx.fillRect(0, 0, sheet.width, sheet.height);
  DESIGNS[design.template](ctx, texts, { logo, logos, signatories, background }, design, sheet);
  return { canvas, width: sheet.width / 10, height: sheet.height / 10 };
}

module.exports = { drawCertificate, release };
