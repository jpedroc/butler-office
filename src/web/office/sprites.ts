import type { AvatarSpec } from "../../connectors/types";

export const BUTLER_AVATAR: AvatarSpec = { body: "#1f1f2e", hair: "#bfbfbf", accent: "#c1121f", glyph: "🎩" };

const SKIN = ["#f1c27d", "#e0ac69", "#c68642", "#8d5524", "#ffdbac"];

export interface CharDraw {
  kind: string; // harness id or "butler"
  avatar: AvatarSpec;
  x: number; // top-left logical px
  y: number;
  frame: number; // walking frame 0..3
  walking: boolean;
  facing: 1 | -1;
  skin?: number;
  phoneGlow?: boolean;
}

/** Draws a 10x16 pixel character. */
export function drawCharacter(ctx: CanvasRenderingContext2D, c: CharDraw): void {
  const x = Math.round(c.x);
  const bob = c.walking && (c.frame === 1 || c.frame === 3) ? -1 : 0;
  const y = Math.round(c.y) + bob;
  const px = (dx: number, dy: number, w: number, h: number, col: string) => {
    ctx.fillStyle = col;
    const rx = c.facing === 1 ? x + dx : x + (10 - dx - w);
    ctx.fillRect(rx, y + dy, w, h);
  };
  const skin = SKIN[(c.skin ?? 0) % SKIN.length]!;
  const a = c.avatar;
  const pants = c.kind === "butler" ? "#14141f" : "#2f3e5c";

  // shadow
  ctx.fillStyle = "rgba(0,0,0,0.28)";
  ctx.fillRect(x + 1, Math.round(c.y) + 16, 8, 1);
  ctx.fillRect(x + 2, Math.round(c.y) + 17, 6, 1);

  // legs (walk cycle)
  const lift = c.walking ? (c.frame % 2 === 0 ? 1 : 0) : 0;
  px(2, 12, 3, 3 - lift, pants);
  px(5, 12, 3, 3 - (c.walking ? 1 - lift : 0), pants);
  px(2, 15 - lift, 3, 1, "#1a1a1a");
  px(5, 15 - (c.walking ? 1 - lift : 0), 3, 1, "#1a1a1a");

  // body
  px(1, 6, 8, 6, a.body);
  px(1, 6, 8, 1, shade(a.body, 0.15));
  // arms
  const swing = c.walking ? (c.frame % 2 === 0 ? 1 : -1) : 0;
  px(0, 7 + Math.max(0, swing), 1, 4, a.body);
  px(9, 7 + Math.max(0, -swing), 1, 4, a.body);
  px(0, 11 + Math.max(0, swing), 1, 1, skin);
  px(9, 11 + Math.max(0, -swing), 1, 1, skin);

  // head
  px(2, 1, 6, 5, skin);
  px(2, 0, 6, 2, a.hair);
  px(2, 2, 1, 2, a.hair);
  px(7, 2, 1, 1, a.hair);
  px(6, 3, 1, 1, "#1b1b1b");
  px(4, 3, 1, 1, "#1b1b1b");
  px(4, 5, 2, 1, shade(skin, -0.2));

  switch (c.kind) {
    case "butler":
      px(4, 6, 2, 5, "#f5f5f5");
      px(4, 6, 2, 1, a.accent);
      px(3, 6, 1, 1, a.accent);
      px(6, 6, 1, 1, a.accent);
      px(2, -1, 6, 1, "#111");
      px(3, -3, 4, 2, "#111");
      break;
    case "nitro":
      // lightning bolt
      px(5, 7, 1, 1, a.accent);
      px(4, 8, 2, 1, a.accent);
      px(4, 9, 1, 1, a.accent);
      px(3, 10, 1, 1, a.accent);
      // phone in hand
      px(9, 9, 2, 3, "#222");
      px(9, 10, 2, 1, c.phoneGlow ? "#7ee8fa" : "#3a86ff");
      break;
    case "claude":
      px(4, 8, 2, 2, a.accent);
      px(3, 9, 4, 0 + 1, a.accent);
      break;
    case "codex":
      px(1, 5, 8, 1, shade(a.body, -0.2));
      px(4, 8, 2, 1, a.accent);
      px(4, 10, 2, 1, a.accent);
      break;
    case "cursor":
      px(3, 3, 2, 1, a.accent);
      px(5, 3, 2, 1, a.accent);
      px(4, 8, 1, 3, a.accent);
      px(5, 9, 1, 1, a.accent);
      break;
    case "copilot":
      px(1, 1, 1, 3, a.accent);
      px(8, 1, 1, 3, a.accent);
      px(2, -1, 6, 1, a.accent);
      px(4, 8, 2, 2, a.accent);
      break;
    default:
      px(4, 8, 2, 2, a.accent);
  }
}

/** Lightens (amt>0) or darkens (amt<0) a hex colour. */
export function shade(hex: string, amt: number): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v: number) => Math.max(0, Math.min(255, Math.round(v + (amt > 0 ? (255 - v) * amt : v * amt))));
  const r = ch((n >> 16) & 255), g = ch((n >> 8) & 255), b = ch(n & 255);
  return "#" + ((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1);
}
