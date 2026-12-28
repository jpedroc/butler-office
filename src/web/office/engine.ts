import type { AvatarSpec } from "../../connectors/types";
import { drawCharacter, shade, BUTLER_AVATAR } from "./sprites";
import { drawNameplate, drawTag, drawText } from "./pixelFont";

export const W = 480;
export const H = 272;
const ROOM_W = 160;
const TOP_H = 120;
const HALL_Y0 = 120;
const HALL_Y1 = 146;
const BOT_Y = 146;
const WALL_TOP = 30;
const WALL_BOT = 26;
const HALL_WALK_Y = 122; // top-left y of a character walking in the hallway
const SPEED = 42; // logical px / second

export interface Pt { x: number; y: number }

export const DESKS: Pt[] = [
  { x: 14, y: 64 },
  { x: 90, y: 64 },
  { x: 14, y: 100 },
  { x: 90, y: 100 },
];

export type RoomId = string; // project id or "copa" | "hub" | "biblioteca"

export interface RoomInfo { id: RoomId | null; name: string; col: number; row: 0 | 1 }

export interface DesiredEntity {
  kind: string;
  avatar: AvatarSpec;
  target: Pt;
  label: string;
  /** Harness badge (e.g. NI) drawn in the harness uniform colour. */
  badge: string;
  status?: "running" | "waiting" | "idle";
  seated: boolean;
  room: number; // room index 0..5
}

interface Entity extends DesiredEntity {
  key: string;
  x: number;
  y: number;
  path: Pt[];
  frame: number;
  frameT: number;
  facing: 1 | -1;
  leaving: boolean;
  skin: number;
  wanderT: number;
}

interface Packet { path: Pt[]; len: number; d: number; color: string }

const hash = (n: number) => {
  const s = Math.sin(n * 12.9898 + 78.233) * 43758.5453;
  return s - Math.floor(s);
};

export const deskCharPos = (room: number, desk: number): Pt => {
  const d = DESKS[desk % DESKS.length]!;
  return { x: room * ROOM_W + d.x + 28, y: d.y - 12 };
};

const IDLE_SPOTS: Pt[] = [
  { x: 40, y: 196 }, { x: 78, y: 204 }, { x: 116, y: 196 }, { x: 56, y: 236 }, { x: 98, y: 240 },
  { x: 350, y: 206 }, { x: 394, y: 214 }, { x: 436, y: 204 },
];
export const idleSpot = (i: number): Pt => IDLE_SPOTS[i % IDLE_SPOTS.length]!;
export const roomOfPoint = (p: Pt): number => Math.min(2, Math.max(0, Math.floor((p.x + 5) / ROOM_W))) + (p.y + 16 > HALL_Y0 + 10 ? 3 : 0);
const doorX = (room: number) => (room % 3) * ROOM_W + 75;
export const HUB_SPAWN: Pt = { x: 235, y: 186 };
const RACK: Pt = { x: 176, y: 150 };

/** Waypoints between two points, going through doors and the hallway. */
export function pathBetween(from: Pt, to: Pt): Pt[] {
  const ra = roomOfPoint(from);
  const rb = roomOfPoint(to);
  if (ra === rb) return [{ x: to.x, y: from.y }, to];
  const da = doorX(ra);
  const db = doorX(rb);
  return [
    { x: da, y: from.y },
    { x: da, y: HALL_WALK_Y },
    { x: db, y: HALL_WALK_Y },
    { x: db, y: to.y },
    to,
  ];
}

const polyLen = (pts: Pt[]) => pts.slice(1).reduce((s, p, i) => s + Math.abs(p.x - pts[i]!.x) + Math.abs(p.y - pts[i]!.y), 0);

export class OfficeEngine {
  night = false;
  rooms: RoomInfo[] = [];
  selected: RoomId | null = null;
  hover = -1;
  /** Active sessions per top room that do not fit on the 4 desks. */
  overflow: number[] = [0, 0, 0];
  private ents = new Map<string, Entity>();
  private packets: Packet[] = [];
  private bg: HTMLCanvasElement | null = null;
  private bgKey = "";
  private synced = false;
  private butlerHop = 0;
  private t = 0;

  sync(desired: Map<string, DesiredEntity>): void {
    let skinSeed = 0;
    for (const [key, d] of desired) {
      skinSeed++;
      const e = this.ents.get(key);
      if (!e) {
        const start = this.synced && !key.startsWith("idle:") ? { ...HUB_SPAWN } : { ...d.target };
        const ent: Entity = {
          ...d,
          key,
          x: start.x,
          y: start.y,
          path: this.synced && !key.startsWith("idle:") ? pathBetween(start, d.target) : [],
          frame: 0,
          frameT: 0,
          facing: 1,
          leaving: false,
          skin: (hash(key.length * 31 + skinSeed) * 5) | 0,
          wanderT: 2 + hash(skinSeed) * 4,
        };
        this.ents.set(key, ent);
        if (this.synced && !key.startsWith("idle:")) this.addPacket(d.target, d.avatar.accent || d.avatar.body || "#7ee8fa");
      } else {
        const moved = Math.abs(e.target.x - d.target.x) + Math.abs(e.target.y - d.target.y) > 0.5;
        Object.assign(e, { ...d, target: d.target });
        e.leaving = false;
        if (moved) e.path = pathBetween({ x: e.x, y: e.y }, d.target);
      }
    }
    for (const [key, e] of this.ents) {
      if (!desired.has(key) && !e.leaving) {
        e.leaving = true;
        e.seated = false;
        e.status = "idle";
        e.path = pathBetween({ x: e.x, y: e.y }, HUB_SPAWN);
      }
    }
    this.synced = true;
  }

  addPacket(to: Pt, color: string): void {
    const from = { x: RACK.x + 4, y: RACK.y + 30 };
    const dest = { x: to.x - 10, y: to.y + 10 };
    const path = [from, ...pathBetween(from, dest)];
    this.packets.push({ path, len: polyLen(path), d: 0, color });
    this.butlerHop = 0.6;
  }

  update(dt: number): void {
    this.t += dt;
    this.butlerHop = Math.max(0, this.butlerHop - dt);
    for (const [key, e] of this.ents) {
      if (e.path.length) {
        const tgt = e.path[0]!;
        const dx = tgt.x - e.x;
        const dy = tgt.y - e.y;
        const dist = Math.hypot(dx, dy);
        const step = SPEED * dt;
        if (dist <= step) {
          e.x = tgt.x;
          e.y = tgt.y;
          e.path.shift();
        } else {
          e.x += (dx / dist) * step;
          e.y += (dy / dist) * step;
        }
        if (Math.abs(dx) > 0.3) e.facing = dx > 0 ? 1 : -1;
        e.frameT += dt;
        if (e.frameT > 0.14) {
          e.frameT = 0;
          e.frame = (e.frame + 1) % 4;
        }
        if (!e.path.length && e.leaving) this.ents.delete(key);
      } else if (key.startsWith("idle:")) {
        e.wanderT -= dt;
        if (e.wanderT <= 0) {
          e.wanderT = 3 + hash(this.t + e.x) * 5;
          const base = e.target;
          const nx = base.x + (hash(this.t * 3 + e.y) - 0.5) * 26;
          const ny = base.y + (hash(this.t * 7 + e.x) - 0.5) * 10;
          e.path = [{ x: nx, y: e.y }, { x: nx, y: ny }];
        }
      }
    }
    for (const p of this.packets) p.d += 120 * dt;
    this.packets = this.packets.filter((p) => p.d < p.len);
  }

  roomAt(lx: number, ly: number): number {
    if (ly >= HALL_Y0 && ly < HALL_Y1) return -1;
    const col = Math.min(2, Math.max(0, Math.floor(lx / ROOM_W)));
    return col + (ly >= BOT_Y ? 3 : 0);
  }

  draw(ctx: CanvasRenderingContext2D): void {
    ctx.imageSmoothingEnabled = false;
    const key = (this.night ? "n" : "d") + this.rooms.map((r) => r.name).join("|");
    if (!this.bg || key !== this.bgKey) {
      this.bg = document.createElement("canvas");
      this.bg.width = W;
      this.bg.height = H;
      const b = this.bg.getContext("2d")!;
      b.imageSmoothingEnabled = false;
      drawStatic(b, this.rooms, this.night);
      this.bgKey = key;
    }
    ctx.drawImage(this.bg, 0, 0);
    const t = this.t;

    // animated props
    drawRack(ctx, RACK.x, RACK.y, t);
    drawCoffeeSteam(ctx, 31, 160, t);

    // y-sorted drawables: desks + characters
    type D = { y: number; draw: () => void };
    const list: D[] = [];
    for (let r = 0; r < 3; r++) {
      DESKS.forEach((d, i) => {
        const occupied = [...this.ents.values()].some((e) => e.seated && !e.path.length && e.room === r && Math.abs(e.x - deskCharPos(r, i).x) < 1 && Math.abs(e.y - deskCharPos(r, i).y) < 1);
        list.push({ y: d.y + 12, draw: () => drawDesk(ctx, r * ROOM_W + d.x, d.y, t, r * 10 + i, occupied) });
      });
    }
    list.push({ y: 228, draw: () => drawDesk(ctx, 212, 216, t, 99, true) });
    const butler = { x: 238, y: 204 - (this.butlerHop > 0 ? Math.round(Math.abs(Math.sin(this.butlerHop * 12)) * 2) : 0) };
    list.push({ y: 208, draw: () => drawCharacter(ctx, { kind: "butler", avatar: BUTLER_AVATAR, x: butler.x, y: butler.y, frame: 0, walking: false, facing: -1, skin: 4 }) });
    for (const e of this.ents.values()) {
      list.push({
        y: e.y + (e.seated && !e.path.length ? 4 : 16),
        draw: () =>
          drawCharacter(ctx, { kind: e.kind, avatar: e.avatar, x: e.x, y: e.y, frame: e.frame, walking: e.path.length > 0, facing: e.seated && !e.path.length ? -1 : e.facing, skin: e.skin, phoneGlow: Math.floor(t * 3) % 2 === 0 }),
      });
    }
    list.sort((a, b) => a.y - b.y).forEach((d) => d.draw());

    // packets
    for (const p of this.packets) {
      const pos = pointAt(p.path, p.d);
      for (let k = 0; k < 4; k++) {
        const tp = pointAt(p.path, Math.max(0, p.d - k * 5));
        ctx.fillStyle = k === 0 ? "#ffffff" : p.color;
        ctx.globalAlpha = 1 - k * 0.22;
        ctx.fillRect(Math.round(tp.x) - 1, Math.round(tp.y) - 1, k === 0 ? 3 : 2, k === 0 ? 3 : 2);
      }
      ctx.globalAlpha = 0.35;
      ctx.fillStyle = p.color;
      ctx.fillRect(Math.round(pos.x) - 3, Math.round(pos.y) - 3, 7, 7);
      ctx.globalAlpha = 1;
    }

    // night overlay + glows
    if (this.night) {
      ctx.fillStyle = "rgba(10,14,48,0.52)";
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = "lighter";
      for (let r = 0; r < 3; r++) DESKS.forEach((d) => glow(ctx, r * ROOM_W + d.x + 11, d.y - 4, 12, "rgba(80,160,255,0.16)"));
      glow(ctx, 219, 212, 12, "rgba(80,160,255,0.16)");
      glow(ctx, RACK.x + 8, RACK.y + 20, 16, "rgba(60,255,120,0.12)");
      glow(ctx, 146, 186, 22, "rgba(255,200,100,0.18)");
      glow(ctx, 462, 186, 22, "rgba(255,200,100,0.18)");
      for (const p of this.packets) {
        const pos = pointAt(p.path, p.d);
        glow(ctx, pos.x, pos.y, 8, "rgba(255,255,160,0.35)");
      }
      ctx.globalCompositeOperation = "source-over";
    }

    // labels + status bubbles
    for (const e of this.ents.values()) {
      const cx = e.x + 5;
      drawNameplate(ctx, e.label, e.badge, e.avatar.body, cx, e.y - 12);
      if (e.status === "running" && e.seated && !e.path.length) {
        const dots = 1 + (Math.floor(t * 3 + e.x) % 3);
        for (let i = 0; i < dots; i++) {
          ctx.fillStyle = "#fff";
          ctx.fillRect(Math.round(e.x) + 11 + i * 2, Math.round(e.y) - 2, 1, 1);
        }
      }
      if (e.status === "waiting") {
        ctx.fillStyle = "#e63946";
        ctx.fillRect(Math.round(e.x) + 11, Math.round(e.y) - 4, 5, 7);
        drawText(ctx, "!", Math.round(e.x) + 12, Math.round(e.y) - 3, "#fff");
      }
    }
    drawTag(ctx, "MORDOMO", butler.x + 5, butler.y - 12, "rgba(193,18,31,0.9)", "#fff");

    // +N overflow badges
    this.overflow.forEach((n, r) => {
      if (n <= 0) return;
      const label = "+" + n;
      const bx = r * ROOM_W + ROOM_W - 12 - label.length * 4;
      ctx.fillStyle = "#000";
      ctx.fillRect(bx - 1, 41, label.length * 4 + 7, 11);
      ctx.fillStyle = "#e63946";
      ctx.fillRect(bx, 42, label.length * 4 + 5, 9);
      drawText(ctx, label, bx + 3, 44, "#ffffff");
    });

    // hover + selection
    const sel = this.rooms.findIndex((r) => r.id !== null && r.id === this.selected);
    if (this.hover >= 0 && this.hover !== sel) outlineRoom(ctx, this.hover, "rgba(255,255,255,0.55)", 0);
    if (sel >= 0) outlineRoom(ctx, sel, "#ffd60a", Math.floor(t * 8) % 4);
  }
}

function pointAt(path: Pt[], d: number): Pt {
  let left = d;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    const seg = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    if (left <= seg && seg > 0) {
      const k = left / seg;
      return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
    }
    left -= seg;
  }
  return path[path.length - 1]!;
}

function glow(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, color);
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
}

function outlineRoom(ctx: CanvasRenderingContext2D, idx: number, color: string, phase: number) {
  const col = idx % 3;
  const top = idx < 3;
  const x = col * ROOM_W + 2;
  const y = top ? 2 : BOT_Y + 2;
  const w = ROOM_W - 4;
  const h = (top ? TOP_H : H - BOT_Y) - 4;
  ctx.fillStyle = color;
  for (let i = 0; i < w; i++) if ((i + phase) % 4 < 2) { ctx.fillRect(x + i, y, 1, 1); ctx.fillRect(x + w - 1 - i, y + h - 1, 1, 1); }
  for (let i = 0; i < h; i++) if ((i + phase) % 4 < 2) { ctx.fillRect(x + w - 1, y + i, 1, 1); ctx.fillRect(x, y + h - 1 - i, 1, 1); }
}

/* ---------------- static scenery ---------------- */

function rect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, col: string) {
  c.fillStyle = col;
  c.fillRect(x, y, w, h);
}

function planks(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, base: string) {
  rect(c, x, y, w, h, base);
  for (let row = 0; row * 6 < h; row++) {
    const ry = y + row * 6;
    for (let px = -((row % 2) * 12); px < w; px += 24) {
      const v = hash(row * 13 + px) * 0.08 - 0.04;
      rect(c, x + Math.max(0, px), ry, Math.min(24, w - Math.max(0, px)), Math.min(6, y + h - ry), shade(base, v));
      rect(c, x + Math.max(0, px), ry, 1, Math.min(6, y + h - ry), shade(base, -0.22));
    }
    rect(c, x, ry, w, 1, shade(base, -0.18));
  }
}

function wall(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, base: string) {
  rect(c, x, y, w, h, base);
  for (let i = x; i < x + w; i += 8) rect(c, i, y + 3, 1, h - 6, shade(base, 0.06));
  rect(c, x, y, w, 2, shade(base, -0.3));
  rect(c, x, y + h - 3, w, 3, "#5a3a22");
  rect(c, x, y + h - 3, w, 1, "#7a5232");
}

function windowAt(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, night: boolean) {
  rect(c, x - 1, y - 1, w + 2, h + 2, "#6b4f2a");
  rect(c, x, y, w, h, night ? "#132042" : "#8fd3ff");
  rect(c, x, y, w, Math.floor(h / 3), night ? "#0b1530" : "#b8e6ff");
  if (night) {
    for (let i = 0; i < 4; i++) rect(c, x + 2 + ((hash(x + i) * (w - 4)) | 0), y + 1 + ((hash(y + i * 3) * (h - 3)) | 0), 1, 1, "#fff8c4");
    rect(c, x + w - 5, y + 2, 3, 3, "#f8f3d0");
  } else {
    rect(c, x + 3, y + h - 5, 6, 2, "#ffffff");
    rect(c, x + 5, y + h - 6, 3, 1, "#ffffff");
  }
  rect(c, x + Math.floor(w / 2), y, 1, h, "#6b4f2a");
  rect(c, x, y + Math.floor(h / 2), w, 1, "#6b4f2a");
  rect(c, x - 2, y + h + 1, w + 4, 2, "#8a6a3a");
}

function bookshelf(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, seed: number) {
  rect(c, x, y, w, h, "#5c3a1e");
  rect(c, x + 1, y + 1, w - 2, h - 2, "#3b2412");
  const colors = ["#e63946", "#457b9d", "#f4a261", "#2a9d8f", "#e9c46a", "#8338ec", "#fefae0"];
  for (let sy = y + 1; sy + 7 <= y + h - 1; sy += 8) {
    let bx = x + 2;
    let i = 0;
    while (bx < x + w - 3) {
      const bw = 2 + ((hash(seed + sy * 7 + i) * 2) | 0);
      const bh = 5 + ((hash(seed + bx * 3 + i) * 2) | 0);
      rect(c, bx, sy + 7 - bh, bw, bh, colors[(hash(seed + i * 5 + sy) * colors.length) | 0]!);
      bx += bw + (hash(i + seed) > 0.85 ? 2 : 0);
      i++;
    }
    rect(c, x + 1, sy + 7, w - 2, 1, "#6e4626");
  }
}

function whiteboard(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, seed: number) {
  rect(c, x - 1, y - 1, w + 2, h + 2, "#9aa0a6");
  rect(c, x, y, w, h, "#f8f9fa");
  const cols = ["#1d4ed8", "#dc2626", "#16a34a"];
  for (let i = 0; i < 4; i++) rect(c, x + 2, y + 2 + i * 3, 4 + ((hash(seed + i) * (w - 8)) | 0), 1, cols[i % 3]!);
  rect(c, x + w - 8, y + 3, 5, 5, "#fde68a");
  rect(c, x + 2, y + h + 1, w - 4, 1, "#6b7280");
}

function plant(c: CanvasRenderingContext2D, x: number, y: number) {
  const g1 = "#2d6a4f", g2 = "#40916c", g3 = "#74c69d";
  rect(c, x + 3, y, 2, 3, g2);
  rect(c, x, y + 2, 3, 2, g1);
  rect(c, x + 5, y + 1, 3, 3, g1);
  rect(c, x + 1, y + 4, 6, 3, g2);
  rect(c, x + 2, y + 3, 1, 1, g3);
  rect(c, x + 6, y + 4, 1, 1, g3);
  rect(c, x + 1, y + 7, 6, 5, "#bc6c25");
  rect(c, x + 1, y + 7, 6, 1, "#dda15e");
}

function drawDesk(c: CanvasRenderingContext2D, x: number, y: number, t: number, seed: number, active: boolean) {
  // monitor
  const mx = x + 4, my = y - 10;
  rect(c, mx + 6, my + 9, 2, 2, "#333");
  rect(c, mx, my, 14, 10, "#1b1b1f");
  rect(c, mx + 1, my + 1, 12, 8, active ? "#0b1a2a" : "#20242b");
  if (active) {
    const off = Math.floor(t * 2.5 + seed);
    const cols = ["#7ee787", "#79c0ff", "#ff7b72", "#d2a8ff", "#ffa657"];
    for (let i = 0; i < 4; i++) {
      const n = off + i;
      const ind = (hash(n * 3.1 + seed) * 3) | 0;
      const len = 2 + ((hash(n * 7.7 + seed) * (8 - ind)) | 0);
      rect(c, mx + 2 + ind, my + 2 + i * 2, len, 1, cols[(hash(n + seed * 2) * cols.length) | 0]!);
    }
    if (Math.floor(t * 2) % 2 === 0) rect(c, mx + 11, my + 8, 1, 1, "#ffffff");
  }
  // desk
  rect(c, x, y, 44, 4, "#a0522d");
  rect(c, x, y, 44, 1, "#c97b4a");
  rect(c, x + 1, y + 4, 42, 7, "#7a3e1d");
  rect(c, x + 30, y + 5, 10, 4, "#8b4a24");
  rect(c, x + 34, y + 6, 2, 1, "#d4a373");
  rect(c, x + 1, y + 11, 2, 1, "#4a2511");
  rect(c, x + 41, y + 11, 2, 1, "#4a2511");
  // keyboard + mug
  rect(c, x + 20, y + 1, 7, 2, "#3a3a44");
  rect(c, x + 38, y - 3, 3, 3, "#f1faee");
}

function drawRack(c: CanvasRenderingContext2D, x: number, y: number, t: number) {
  rect(c, x, y, 16, 42, "#0d0d12");
  rect(c, x + 1, y + 1, 14, 40, "#1c1c26");
  for (let r = 0; r < 9; r++) {
    const ry = y + 3 + r * 4;
    rect(c, x + 2, ry, 12, 3, "#2a2a38");
    for (let k = 0; k < 3; k++) {
      const on = hash(Math.floor(t * 6) + r * 7 + k * 13) > 0.4;
      rect(c, x + 3 + k * 3, ry + 1, 1, 1, on ? (k === 2 ? "#ffb703" : "#38f27a") : "#244d33");
    }
    rect(c, x + 12, ry + 1, 1, 1, "#4cc9f0");
  }
  drawText(c, "BUS", x + 2, y + 42 - 7 + 8, "#4cc9f0");
}

function drawCoffeeSteam(c: CanvasRenderingContext2D, x: number, y: number, t: number) {
  for (let i = 0; i < 4; i++) {
    const phase = (t * 6 + i * 2) % 8;
    const sx = x + Math.round(Math.sin(t * 3 + i) * 1.5);
    const sy = y - 2 - phase * 1.5;
    c.globalAlpha = Math.max(0, 0.7 - phase / 10);
    rect(c, sx, sy, 1, 2, "#ffffff");
    c.globalAlpha = 1;
  }
}

function drawStatic(c: CanvasRenderingContext2D, rooms: RoomInfo[], night: boolean) {
  rect(c, 0, 0, W, H, "#2a1d14");
  const wallCols = ["#e9d8a6", "#cde4d0", "#d9cbe8"];
  // top rooms
  for (let r = 0; r < 3; r++) {
    const x = r * ROOM_W;
    planks(c, x + 2, WALL_TOP, ROOM_W - 4, TOP_H - WALL_TOP - 2, r === 1 ? "#b07a4a" : "#a86f3e");
    wall(c, x + 2, 2, ROOM_W - 4, WALL_TOP - 2, wallCols[r]!);
    windowAt(c, x + 10, 8, 22, 14, night);
    windowAt(c, x + 40, 8, 22, 14, night);
    whiteboard(c, x + 72, 9, 30, 13, r * 5);
    bookshelf(c, x + 112, 6, 40, 24, r * 17);
    plant(c, x + 144, 104 - 2);
    plant(c, x + 6, 104 - 2);
    // rug under desks
    
    const room = rooms[r];
    const label = room?.name ?? "Sala livre";
    drawTag(c, label.length > 30 ? label.slice(0, 29) + "." : label, x + ROOM_W / 2, 21, room?.id ? "#3d2c52" : "#6b6b6b", "#ffe8a3");
  }
  // hallway carpet
  rect(c, 0, HALL_Y0, W, HALL_Y1 - HALL_Y0, "#6d1a12");
  rect(c, 0, HALL_Y0 + 3, W, HALL_Y1 - HALL_Y0 - 6, "#9b2226");
  rect(c, 0, HALL_Y0 + 4, W, 1, "#e9c46a");
  rect(c, 0, HALL_Y1 - 5, W, 1, "#e9c46a");
  for (let x = 6; x < W; x += 14) {
    const cy = HALL_Y0 + 13;
    rect(c, x + 2, cy - 2, 1, 1, "#e9c46a");
    rect(c, x + 1, cy - 1, 3, 1, "#e9c46a");
    rect(c, x, cy, 5, 1, "#e9c46a");
    rect(c, x + 1, cy + 1, 3, 1, "#e9c46a");
    rect(c, x + 2, cy + 2, 1, 1, "#e9c46a");
  }
  // doors (gaps) to the hallway
  for (let r = 0; r < 3; r++) {
    rect(c, r * ROOM_W + 70, TOP_H - 2, 22, 3, "#8a5a32");
    rect(c, r * ROOM_W + 70, BOT_Y - 1, 22, 3, "#8a5a32");
  }
  // bottom rooms
  const bottomFloors = ["#9c6b3c", "#7d5a8c", "#8f6a3f"];
  const bottomWalls = ["#f2cc8f", "#2b2d42", "#d8e2dc"];
  for (let r = 0; r < 3; r++) {
    const x = r * ROOM_W;
    if (r === 1) {
      // checkered hub floor
      for (let yy = BOT_Y + WALL_BOT; yy < H - 2; yy += 8)
        for (let xx = x + 2; xx < x + ROOM_W - 2; xx += 8)
          rect(c, xx, yy, Math.min(8, x + ROOM_W - 2 - xx), Math.min(8, H - 2 - yy), ((xx + yy) / 8) % 2 === 0 ? "#3c3f58" : "#4a4e69");
    } else {
      planks(c, x + 2, BOT_Y + WALL_BOT, ROOM_W - 4, H - BOT_Y - WALL_BOT - 2, bottomFloors[r]!);
    }
    wall(c, x + 2, BOT_Y + 1, ROOM_W - 4, WALL_BOT - 1, bottomWalls[r]!);
  }
  // Copa (lounge)
  rect(c, 8, 162, 46, 4, "#6c584c");
  rect(c, 8, 166, 46, 14, "#a98467");
  rect(c, 8, 166, 46, 1, "#c9a27e");
  rect(c, 24, 150, 14, 14, "#495057");
  rect(c, 25, 151, 12, 3, "#343a40");
  rect(c, 34, 156, 2, 2, "#e63946");
  rect(c, 29, 160, 4, 2, "#f8f9fa");
  rect(c, 44, 159, 6, 3, "#ffffff");
  rect(c, 44, 158, 6, 1, "#6f4518");
  windowAt(c, 66, 152, 22, 14, night);
  bookshelf(c, 100, 150, 30, 22, 77);
  // sofa
  rect(c, 34, 248, 54, 6, "#2a9d8f");
  rect(c, 34, 242, 54, 7, "#21867a");
  rect(c, 32, 244, 4, 12, "#1b6f65");
  rect(c, 86, 244, 4, 12, "#1b6f65");
  rect(c, 40, 248, 20, 1, "#52b7aa");
  rect(c, 62, 248, 20, 1, "#52b7aa");
  // lamp
  rect(c, 145, 186, 3, 3, "#ffd166");
  rect(c, 143, 184, 7, 3, "#f4a261");
  rect(c, 146, 189, 1, 40, "#555");
  rect(c, 143, 229, 7, 2, "#444");
  plant(c, 128, 254);
  drawTag(c, "COPA", 80, 174, "#3d2c52", "#ffe8a3");

  // Hub do Mordomo
  rect(c, 196, 236, 88, 22, "#6a040f");
  rect(c, 198, 238, 84, 18, "#9d0208");
  rect(c, 199, 239, 82, 1, "#ffba08");
  rect(c, 199, 254, 82, 1, "#ffba08");
  rect(c, 214, 152, 52, 14, "#14213d");
  rect(c, 215, 153, 50, 12, "#0b132b");
  drawText(c, "OFFICE BUS", 220, 157, "#4cc9f0");
  bookshelf(c, 278, 150, 30, 22, 123);
  plant(c, 300, 254);
  plant(c, 166, 254);
  drawTag(c, "HUB DO MORDOMO", 240, 174, "#c1121f", "#ffffff");

  // Biblioteca / segundo cerebro
  bookshelf(c, 324, 148, 42, 24, 201);
  bookshelf(c, 368, 148, 42, 24, 233);
  whiteboard(c, 416, 152, 34, 15, 9);
  drawText(c, "SKILLS", 420, 158 + 4, "#1d4ed8");
  rect(c, 370, 228, 50, 4, "#8d5524");
  rect(c, 372, 232, 46, 10, "#6f4518");
  rect(c, 380, 226, 8, 2, "#f1faee");
  rect(c, 396, 225, 6, 3, "#e76f51");
  rect(c, 461, 186, 3, 3, "#ffd166");
  rect(c, 459, 184, 7, 3, "#f4a261");
  rect(c, 462, 189, 1, 40, "#555");
  rect(c, 459, 229, 7, 2, "#444");
  plant(c, 330, 254);
  plant(c, 452, 254);
  drawTag(c, "BIBLIOTECA - SEGUNDO CEREBRO", 400, 174, "#3d2c52", "#ffe8a3");

  // separators
  rect(c, 0, 0, W, 2, "#1a120c");
  rect(c, 0, H - 2, W, 2, "#1a120c");
  for (let r = 0; r <= 3; r++) {
    rect(c, r * ROOM_W - 1, 0, 2, TOP_H, "#1a120c");
    rect(c, r * ROOM_W - 1, BOT_Y, 2, H - BOT_Y, "#1a120c");
  }
  for (let r = 0; r < 3; r++) {
    rect(c, r * ROOM_W, TOP_H - 2, 70, 2, "#1a120c");
    rect(c, r * ROOM_W + 92, TOP_H - 2, 68, 2, "#1a120c");
    rect(c, r * ROOM_W, BOT_Y, 70, 2, "#1a120c");
    rect(c, r * ROOM_W + 92, BOT_Y, 68, 2, "#1a120c");
  }
}
