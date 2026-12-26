/** PDF text in UTF-16, so that names with any letters work. */
const pdfText = (text) =>
  `<FEFF${Array.from({ length: text.length }, (_, i) => text.charCodeAt(i).toString(16).padStart(4, "0")).join("")}>`;

/** A PDF of one page that is filled by one JPEG picture. Sizes are in mm. */
function pictureToPdf(jpeg, { pixelWidth, pixelHeight, width, height, title }) {
  const points = (mm) => ((mm * 72) / 25.4).toFixed(2);
  const page = `${points(width)} 0 0 ${points(height)} 0 0`;
  const content = `q ${page} cm /Picture Do Q`;
  const objects = [
    ["<< /Type /Catalog /Pages 2 0 R /ViewerPreferences << /DisplayDocTitle true >> >>"],
    ["<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${points(width)} ${points(height)}] /Contents 4 0 R /Resources << /XObject << /Picture 5 0 R >> >> >>`,
    ],
    [`<< /Length ${content.length} >>\nstream\n${content}\nendstream`],
    [
      `<< /Type /XObject /Subtype /Image /Width ${pixelWidth} /Height ${pixelHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
      jpeg,
      "\nendstream",
    ],
    [`<< /Title ${pdfText(title)} >>`],
  ];

  const parts = [];
  let length = 0;
  const add = (part) => {
    const bytes = Buffer.from(part);
    parts.push(bytes);
    length += bytes.length;
  };
  add("%PDF-1.4\n");
  // The table at the end lists where each object starts.
  const starts = objects.map((object, index) => {
    const start = length;
    add(`${index + 1} 0 obj\n`);
    object.forEach(add);
    add("\nendobj\n");
    return start;
  });
  const table = length;
  add(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`);
  starts.forEach((start) => add(`${String(start).padStart(10, "0")} 00000 n \n`));
  add(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${table}\n%%EOF\n`);
  return Buffer.concat(parts);
}

module.exports = pictureToPdf;
