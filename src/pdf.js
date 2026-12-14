// A tiny PDF writer: A4 pages, Helvetica text, lines and filled boxes. No dependencies.
const W = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
// Characters outside Latin-1 become their closest plain form.
const latin = s => String(s).replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...').replace(/[^\x20-\x7e\xa0-\xff]/g, '?');
export const textWidth = (s, size) => [...latin(s)].reduce((w, c) => w + (W[c.charCodeAt(0) - 32] ?? 556), 0) * size / 1000;
export function wrap(s, size, max) {
  const out = [];
  for (const para of String(s).split('\n')) {
    let line = '';
    for (let word of para.split(/\s+/)) {
      while (textWidth(word, size) > max) { // a single very long word is cut to fit
        let n = word.length; while (n > 1 && textWidth(word.slice(0, n), size) > max) n--;
        if (line) { out.push(line); line = ''; }
        out.push(word.slice(0, n)); word = word.slice(n);
      }
      const next = line ? line + ' ' + word : word;
      if (textWidth(next, size) > max) { out.push(line); line = word; } else line = next;
    }
    out.push(line);
  }
  return out;
}
export class Pdf {
  constructor() { this.pages = []; this.page(); }
  page() { this.ops = []; this.pages.push(this.ops); }
  // y runs down from the top of the page (A4 is 595 x 842 points)
  text(s, x, y, { size = 10, bold = false, color = [0.153, 0.153, 0.173], right = false } = {}) {
    if (right) x -= textWidth(s, size) * (bold ? 1.04 : 1);
    this.ops.push(`BT /F${bold ? 2 : 1} ${size} Tf ${color.join(' ')} rg ${x.toFixed(2)} ${(842 - y).toFixed(2)} Td (${latin(s).replace(/[\\()]/g, '\\$&')}) Tj ET`);
  }
  box(x, y, w, h, color) { this.ops.push(`${color.join(' ')} rg ${x} ${(842 - y - h).toFixed(2)} ${w} ${h} re f`); }
  bytes() {
    const objs = ['<< /Type /Catalog /Pages 2 0 R >>', null,
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'];
    const kids = this.pages.map(ops => {
      const body = ops.join('\n');
      objs.push(`<< /Length ${body.length} >>\nstream\n${body}\nendstream`);
      objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${objs.length} 0 R >>`);
      return `${objs.length} 0 R`;
    });
    objs[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`;
    let out = '%PDF-1.4\n'; const at = [];
    objs.forEach((o, i) => { at.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const xref = out.length;
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
    return Uint8Array.from(out, c => c.charCodeAt(0));
  }
}
