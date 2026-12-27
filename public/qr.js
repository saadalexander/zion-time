// Draws a QR code for up to 84 letters. One fixed size (version 5, medium error correction) is all the sign-in link needs.
const N = 37, EXP = [], LOG = []; { let x = 1; for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x > 255) x ^= 285; } }
const mul = (a, b) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0);
function check(data, n) { let g = [1]; for (let i = 0; i < n; i++) { const next = Array(g.length + 1).fill(0); g.forEach((c, j) => { next[j] ^= c; next[j + 1] ^= mul(c, EXP[i]); }); g = next; } const r = [...data, ...Array(n).fill(0)]; for (let i = 0; i < data.length; i++) { const k = r[i]; if (k) g.forEach((c, j) => { r[i + j] ^= mul(c, k); }); } return r.slice(data.length); }
export function qr(text) {
  const bytes = [...new TextEncoder().encode(text)]; if (bytes.length > 84) throw new Error('Too long for a QR code.');
  let bits = '0100' + bytes.length.toString(2).padStart(8, '0') + bytes.map(b => b.toString(2).padStart(8, '0')).join(''); bits += '0'.repeat(Math.min(4, 688 - bits.length)); bits += '0'.repeat((8 - bits.length % 8) % 8);
  const d = bits.match(/.{8}/g).map(b => parseInt(b, 2)); for (let i = 0; d.length < 86; i++) d.push(i % 2 ? 17 : 236);
  const a = d.slice(0, 43), b = d.slice(43), ea = check(a, 24), eb = check(b, 24), all = []; for (let i = 0; i < 43; i++) all.push(a[i], b[i]); for (let i = 0; i < 24; i++) all.push(ea[i], eb[i]);
  const stream = all.map(x => x.toString(2).padStart(8, '0')).join('') + '0000000';
  const base = Array.from({ length: N }, () => Array(N).fill(null)), set = (r, c, v) => { if (r >= 0 && c >= 0 && r < N && c < N) base[r][c] = v ? 1 : 0; };
  for (const [y, x] of [[0, 0], [0, N - 7], [N - 7, 0]]) for (let r = -1; r < 8; r++) for (let c = -1; c < 8; c++) set(y + r, x + c, r >= 0 && r < 7 && c >= 0 && c < 7 && (r % 6 === 0 || c % 6 === 0 || (r > 1 && r < 5 && c > 1 && c < 5)));
  for (let r = -2; r < 3; r++) for (let c = -2; c < 3; c++) set(30 + r, 30 + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
  for (let i = 8; i < N - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  const spots = i => [i < 6 ? [8, i] : i < 8 ? [8, i + 1] : i === 8 ? [7, 8] : [14 - i, 8], i < 7 ? [N - 1 - i, 8] : [8, N - 15 + i]]; for (let i = 0; i < 15; i++) for (const [r, c] of spots(i)) set(r, c, 0); set(N - 8, 8, 1);
  const masks = [(r, c) => (r + c) % 2, r => r % 2, (r, c) => c % 3, (r, c) => (r + c) % 3, (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2, (r, c) => r * c % 2 + r * c % 3, (r, c) => (r * c % 2 + r * c % 3) % 2, (r, c) => ((r + c) % 2 + r * c % 3) % 2];
  let best, low = Infinity;
  masks.forEach((m, k) => {
    const g = base.map(r => [...r]); let i = 0, up = true;
    for (let c = N - 1; c > 0; c -= 2) { if (c === 6) c--; for (let j = 0; j < N; j++) { const r = up ? N - 1 - j : j; for (const x of [c, c - 1]) if (g[r][x] === null) g[r][x] = Number(stream[i++]) ^ (m(r, x) ? 0 : 1); } up = !up; }
    let f = k; for (let j = 0; j < 10; j++) f = (f << 1) ^ ((f >> 9) * 0x537); const fmt = ((k << 10) | f) ^ 0x5412; // medium is 00
    for (let j = 0; j < 15; j++) for (const [r, c] of spots(j)) g[r][c] = (fmt >> (14 - j)) & 1;
    let bad = 0; const lines = [...g, ...g[0].map((_, c) => g.map(r => r[c]))].map(l => l.join('')); for (const l of lines) { for (const run of l.match(/0{5,}|1{5,}/g) || []) bad += run.length - 2; bad += 40 * ((l.match(/(?=10111010000|00001011101)/g) || []).length); }
    for (let r = 1; r < N; r++) for (let c = 1; c < N; c++) if (g[r][c] === g[r - 1][c] && g[r][c] === g[r][c - 1] && g[r][c] === g[r - 1][c - 1]) bad += 3;
    bad += 10 * Math.floor(Math.abs(g.flat().reduce((x, y) => x + y, 0) / N / N * 100 - 50) / 5); if (bad < low) { low = bad; best = g; }
  });
  return `<svg class="qr" viewBox="0 0 ${N + 8} ${N + 8}" role="img" aria-label="QR code" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h${N + 8}v${N + 8}H0z"/><path fill="#000" d="${best.flatMap((r, y) => r.map((v, x) => (v ? `M${x + 4} ${y + 4}h1v1h-1z` : ''))).join('')}"/></svg>`;
}
