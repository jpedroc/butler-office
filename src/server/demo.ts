import type { OfficeBus } from "./bus.js";

/**
 * Seeds a visible multi-session scenario in the demo brain (only once, only for
 * the bundled demo-brain). Each character at a desk is a SESSION, not a harness:
 * - Site Institucional: 4 parallel Nitro sessions (Back, Incidente, Front, Obs)
 * - App Delivery: Codex (API), Nitro (Emulador) and Claude (Review)
 * - Infra & CI: Cursor (Pipeline) + a Copilot deploy held by the approval gate
 * Sessions are registered without executing (run: false) so rooms stay busy.
 */
export async function seedDemo(bus: OfficeBus): Promise<void> {
  if (!(await bus.projects.hasState())) await seedSessions(bus);
  // Pipes: an active "Checkout mobile v2" (5/7 Revisar), a hotfix at the human gate and a finished run.
  await bus.pipes.seedDemo();
}

async function seedSessions(bus: OfficeBus): Promise<void> {
  const ids = new Set((await bus.projects.list()).map((p) => p.id));
  const seed = async (projectId: string, focus: string, prompt: string, capabilities: string[], harness?: string) => {
    if (ids.has(projectId)) await bus.delegate({ projectId, prompt, capabilities, harness, focus, run: false });
  };
  await seed("site-demo", "Back", "Ajustar API do formulário de contato", ["code_edit"], "nitro");
  await seed("site-demo", "Incidente", "Investigar erro 500 no envio do formulário", ["internal_integrations"], "nitro");
  await seed("site-demo", "Front", "Corrigir layout mobile da home", ["code_edit"], "nitro");
  await seed("site-demo", "Obs", "Configurar alertas e painel de erros", ["tests"], "nitro");
  await seed("app-delivery-demo", "API", "Criar endpoint POST /pedidos na API", ["api_backend"], "codex");
  await seed("app-delivery-demo", "Emulador", "Rodar smoke test do checkout no emulador Android", ["mobile_emulator"]);
  await seed("infra-demo", "Pipeline", "Documentar pipeline de CI", ["docs"], "cursor");
  await seed("infra-demo", "Deploy", "Fazer deploy da versão 1.2 em produção", ["devops"], "copilot");
}
