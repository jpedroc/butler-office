import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { initBrain, DEMO_PROJECTS } from "../src/setup/initBrain";

export async function tempBrain(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "butler-brain-"));
  await initBrain(dir, { projects: DEMO_PROJECTS });
  return dir;
}
