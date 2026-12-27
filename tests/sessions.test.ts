import { describe, expect, it } from "vitest";
import { createDefaultRegistry } from "../src/connectors";
import { OfficeBus } from "../src/server/bus";
import { seedDemo } from "../src/server/demo";
import { tempBrain } from "./helpers";

const P = "site-demo";

describe("multiple sessions of the same harness per room", () => {
  it("runs 4 concurrent nitro sessions in one project with isolated worktrees", async () => {
    const bus = new OfficeBus(await tempBrain(), createDefaultRegistry({ simulate: true }));
    const focuses = ["Back", "Incidente", "Front", "Obs"];
    const res = await Promise.all(focuses.map((focus) => bus.delegate({ projectId: P, prompt: focus + " task", harness: "nitro", focus, run: false })));
    const project = await bus.projects.get(P);
    const nitro = project.sessions.filter((s) => s.harness === "nitro" && s.status === "running");
    expect(nitro).toHaveLength(4);
    expect(new Set(nitro.map((s) => s.id)).size).toBe(4);
    expect(nitro.map((s) => s.focus).sort()).toEqual([...focuses].sort());
    expect(new Set(nitro.map((s) => s.desk))).toEqual(new Set([0, 1, 2, 3]));
    // parallel writers: at most one on main, every other one on its own butler/nitro/<id> branch
    const isolated = nitro.filter((s) => s.isolated);
    expect(isolated.length).toBeGreaterThanOrEqual(3);
    for (const s of isolated) expect(s.branch).toBe("butler/nitro/" + s.id);
    expect(new Set(nitro.map((s) => s.branch)).size).toBe(4);
    expect(res.every((r) => r.route.harness === "nitro")).toBe(true);

    // 5th session overflows the 4 desks (+N in the UI)
    const fifth = await bus.delegate({ projectId: P, prompt: "API extra", harness: "nitro", focus: "API", run: false });
    expect(fifth.session.desk).toBe(4);

    // stopping frees the desk for the next session
    await bus.stop(nitro.find((s) => s.desk === 1)!.id);
    const sixth = await bus.delegate({ projectId: P, prompt: "Review", harness: "claude", focus: "Review", run: false });
    expect(sixth.session.desk).toBe(1);
  });

  it("seeds the demo with 4 Nitro sessions (Back, Incidente, Front, Obs) in Site Institucional", async () => {
    const bus = new OfficeBus(await tempBrain(), createDefaultRegistry({ simulate: true }));
    await seedDemo(bus);
    const site = await bus.projects.get(P);
    expect(site.sessions.filter((s) => s.harness === "nitro").map((s) => s.focus)).toEqual(["Back", "Incidente", "Front", "Obs"]);
    const branches = site.sessions.map((s) => s.branch);
    expect(branches[0]).toBe("main");
    expect(branches.slice(1).every((b) => b.startsWith("butler/nitro/"))).toBe(true);
  });

  it("derives a focus label from capabilities when none is given", async () => {
    const bus = new OfficeBus(await tempBrain(), createDefaultRegistry({ simulate: true }));
    const r = await bus.delegate({ projectId: P, prompt: "smoke", capabilities: ["mobile_emulator"], run: false });
    expect(r.session.focus).toBe("Emulador");
  });
});
