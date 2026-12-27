import type { OfficeBus } from "./bus.js";

/**
 * Seeds a visible multi-agent scenario in the demo brain (only once, only for
 * the bundled demo-brain): three agents working in parallel in the same room —
 * codex on the API, nitro on the mobile emulator, claude reviewing — plus
 * cursor on the site and a deploy held by the human-approval gate.
 * Sessions are registered without executing (run: false) so the room stays busy.
 */
export async function seedDemo(bus: OfficeBus): Promise<void> {
  if (await bus.projects.hasState()) return;
  const ids = new Set((await bus.projects.list()).map((p) => p.id));
  const seed = async (projectId: string, prompt: string, capabilities: string[], harness?: string) => {
    if (ids.has(projectId)) await bus.delegate({ projectId, prompt, capabilities, harness, run: false });
  };
  await seed("app-delivery-demo", "Criar endpoint POST /pedidos na API", ["api_backend"], "codex");
  await seed("app-delivery-demo", "Rodar smoke test do checkout no emulador Android", ["mobile_emulator"]);
  await seed("app-delivery-demo", "Revisar PR do carrinho", ["code_review"], "claude");
  await seed("site-demo", "Ajustar layout da home", ["frontend"], "cursor");
  await seed("infra-demo", "Fazer deploy da versão 1.2 em produção", ["devops"], "copilot");
}
