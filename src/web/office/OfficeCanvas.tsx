import { useEffect, useRef } from "react";
import type { ConnectorInfo } from "../../connectors/types";
import type { Project } from "../../shared/types";
import { OfficeEngine, W, H, deskCharPos, idleSpot, type DesiredEntity, type RoomInfo } from "./engine";

export const SPECIAL_ROOMS = ["copa", "hub", "biblioteca"] as const;
const SPECIAL_NAMES: Record<string, string> = { copa: "Copa", hub: "Hub do Mordomo", biblioteca: "Biblioteca" };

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
    const top = projects.slice(0, 3);
    const rooms: RoomInfo[] = [0, 1, 2].map((i) => ({ id: top[i]?.id ?? null, name: top[i]?.name ?? "Sala livre", col: i, row: 0 }));
    SPECIAL_ROOMS.forEach((id, i) => rooms.push({ id, name: SPECIAL_NAMES[id]!, col: i, row: 1 }));
    roomsRef.current = rooms;
    const eng = engineRef.current;
    eng.rooms = rooms;

    const byId = new Map(connectors.map((c) => [c.id, c]));
    const desired = new Map<string, DesiredEntity>();
    const busy = new Set<string>();
    top.forEach((p, i) => {
      for (const s of p.sessions) {
        if (s.status !== "running" && s.status !== "waiting") continue;
        const c = byId.get(s.harness);
        if (!c) continue;
        busy.add(s.harness);
        desired.set("s:" + s.id, {
          kind: s.harness,
          avatar: c.avatar,
          target: deskCharPos(i, s.desk),
          label: c.id,
          status: s.status,
          seated: true,
          room: i,
        });
      }
    });
    let idle = 0;
    for (const c of connectors) {
      if (!c.enabled || busy.has(c.id)) continue;
      const spot = idleSpot(idle++);
      desired.set("idle:" + c.id, { kind: c.id, avatar: c.avatar, target: spot, label: c.id, status: "idle", seated: false, room: spot.x > 300 ? 5 : 3 });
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
