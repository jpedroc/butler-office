import { useEffect, useRef } from "react";
import type { ConnectorInfo } from "../../connectors/types";
import type { Project, Session } from "../../shared/types";
import { OfficeEngine, W, H, DESKS, deskCharPos, idleSpot, type DesiredEntity, type RoomInfo } from "./engine";

export const SPECIAL_ROOMS = ["copa", "hub", "biblioteca"] as const;
const SPECIAL_NAMES: Record<string, string> = { copa: "Copa", hub: "Hub do Mordomo", biblioteca: "Biblioteca" };

export const isActive = (s: Session) => s.status === "running" || s.status === "waiting";

/** Rooms show the 3 busiest projects (stable for ties). */
export function orderRooms(projects: Project[]): Project[] {
  return projects
    .map((p, i) => ({ p, i, n: p.sessions.filter(isActive).length }))
    .sort((a, b) => b.n - a.n || a.i - b.i)
    .map((x) => x.p)
    .slice(0, 3);
}

interface Props {
  projects: Project[];
  connectors: ConnectorInfo[];
  night: boolean;
  selected: string | null;
  onSelect: (roomId: string) => void;
}

export function OfficeCanvas({ projects, connectors, night, selected, onSelect }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<OfficeEngine>(new OfficeEngine());
  const roomsRef = useRef<RoomInfo[]>([]);
  const orderRef = useRef<string[]>([]);

  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d")!;
    ctx.imageSmoothingEnabled = false;
    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      engineRef.current.update(dt);
      engineRef.current.draw(ctx);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  useEffect(() => {
    engineRef.current.night = night;
  }, [night]);

  useEffect(() => {
    engineRef.current.selected = selected;
  }, [selected]);

  useEffect(() => {
    // keep room positions stable once chosen; only refill when a project leaves the top 3
    const wanted = orderRooms(projects).map((p) => p.id);
    const prev = orderRef.current.filter((id) => wanted.includes(id));
    const order = [...prev, ...wanted.filter((id) => !prev.includes(id))].slice(0, 3);
    orderRef.current = order;
    const top = order.map((id) => projects.find((p) => p.id === id)!).filter(Boolean);

    const rooms: RoomInfo[] = [0, 1, 2].map((i) => ({ id: top[i]?.id ?? null, name: top[i]?.name ?? "Sala livre", col: i, row: 0 }));
    SPECIAL_ROOMS.forEach((id, i) => rooms.push({ id, name: SPECIAL_NAMES[id]!, col: i, row: 1 }));
    roomsRef.current = rooms;
    const eng = engineRef.current;
    eng.rooms = rooms;

    const byId = new Map(connectors.map((c) => [c.id, c]));
    const desired = new Map<string, DesiredEntity>();
    const busy = new Set<string>();
    const overflow = [0, 0, 0];
    top.forEach((p, i) => {
      for (const s of p.sessions.filter(isActive)) {
        const c = byId.get(s.harness);
        if (!c) continue;
        busy.add(s.harness);
        if (s.desk >= DESKS.length) {
          overflow[i]!++;
          continue;
        }
        // each character at a desk is one SESSION (same harness may appear many times)
        desired.set("s:" + s.id, {
          kind: s.harness,
          avatar: c.avatar,
          target: deskCharPos(i, s.desk),
          label: s.focus || c.id,
          badge: c.avatar.badge ?? c.id.slice(0, 2).toUpperCase(),
          status: s.status === "waiting" ? "waiting" : "running",
          seated: true,
          room: i,
        });
      }
    });
    eng.overflow = overflow;
    let idle = 0;
    for (const c of connectors) {
      if (!c.enabled || busy.has(c.id)) continue;
      const spot = idleSpot(idle++);
      desired.set("idle:" + c.id, {
        kind: c.id,
        avatar: c.avatar,
        target: spot,
        label: "livre",
        badge: c.avatar.badge ?? c.id.slice(0, 2).toUpperCase(),
        status: "idle",
        seated: false,
        room: spot.x > 300 ? 5 : 3,
      });
    }
    eng.sync(desired);
  }, [projects, connectors]);

  const toLogical = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: ((e.clientX - r.left) * W) / r.width, y: ((e.clientY - r.top) * H) / r.height };
  };

  return (
    <canvas
      ref={ref}
      width={W}
      height={H}
      className="office-canvas"
      aria-label="Escritório pixel-art"
      onMouseMove={(e) => {
        const p = toLogical(e);
        const idx = engineRef.current.roomAt(p.x, p.y);
        engineRef.current.hover = idx >= 0 && roomsRef.current[idx]?.id ? idx : -1;
        e.currentTarget.style.cursor = engineRef.current.hover >= 0 ? "pointer" : "default";
      }}
      onMouseLeave={() => (engineRef.current.hover = -1)}
      onClick={(e) => {
        const p = toLogical(e);
        const idx = engineRef.current.roomAt(p.x, p.y);
        const room = roomsRef.current[idx];
        if (room?.id) onSelect(room.id);
      }}
    />
  );
}
