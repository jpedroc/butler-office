/** Tiny 3x5 pixel font so canvas labels stay crisp at 1:1 logical pixels. */
const G: Record<string, string> = {
  A: "010101111101101", B: "110101110101110", C: "011100100100011", D: "110101101101110",
  E: "111100110100111", F: "111100110100100", G: "011100101101011", H: "101101111101101",
  I: "111010010010111", J: "001001001101010", K: "101101110101101", L: "100100100100111",
  M: "101111111101101", N: "110101101101101", O: "010101101101010", P: "110101110100100",
  Q: "010101101110011", R: "110101110101101", S: "011100010001110", T: "111010010010010",
  U: "101101101101111", V: "101101101101010", W: "101101111111101", X: "101101010101101",
  Y: "101101010010010", Z: "111001010100111",
  "0": "111101101101111", "1": "010110010010111", "2": "110001010100111", "3": "110001010001110",
  "4": "101101111001001", "5": "111100110001110", "6": "011100111101111", "7": "111001010010010",
  "8": "111101111101111", "9": "111101111001110",
  "-": "000000111000000", ".": "000000000000010", "/": "001001010100100", "&": "010101010101011",
  ":": "000010000010000", "(": "010100100100010", ")": "010001001001010", "!": "010010010000010",
  " ": "000000000000000", "_": "000000000000111", "+": "000010111010000",
};

export function normalizeLabel(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase();
}

export function textWidth(text: string): number {
  return normalizeLabel(text).length * 4 - 1;
}

export function drawText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string): void {
  ctx.fillStyle = color;
  let cx = Math.round(x);
  for (const ch of normalizeLabel(text)) {
    const g = G[ch] ?? G[" "]!;
    for (let i = 0; i < 15; i++) if (g[i] === "1") ctx.fillRect(cx + (i % 3), Math.round(y) + Math.floor(i / 3), 1, 1);
    cx += 4;
  }
}

/** Label on a dark rounded plaque. */
export function drawTag(ctx: CanvasRenderingContext2D, text: string, cx: number, y: number, bg: string, fg: string): void {
  const w = textWidth(text) + 4;
  const x = Math.round(cx - w / 2);
  ctx.fillStyle = bg;
  ctx.fillRect(x + 1, y, w - 2, 9);
  ctx.fillRect(x, y + 1, w, 7);
  drawText(ctx, text, x + 2, y + 2, fg);
}

/** Nameplate: [harness badge in uniform colour] + focus label. */
export function drawNameplate(ctx: CanvasRenderingContext2D, label: string, badge: string, badgeColor: string, cx: number, y: number): void {
  const bw = textWidth(badge) + 4;
  const lw = textWidth(label) + 4;
  const w = bw + lw;
  const x = Math.round(cx - w / 2);
  ctx.fillStyle = "rgba(20,16,30,0.86)";
  ctx.fillRect(x + 1, y, w - 2, 9);
  ctx.fillRect(x, y + 1, w, 7);
  ctx.fillStyle = badgeColor;
  ctx.fillRect(x + 1, y + 1, bw - 1, 7);
  const n = parseInt(badgeColor.slice(1), 16);
  const lum = ((n >> 16) & 255) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114;
  drawText(ctx, badge, x + 3, y + 2, lum > 150 ? "#1b1b1b" : "#ffffff");
  drawText(ctx, label, x + bw + 2, y + 2, "#fff6d5");
}
