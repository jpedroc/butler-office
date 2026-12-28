/** Helpers so every harness picker/default in the UI comes from /api/connectors, never from a hardcoded id. */

export interface ConnectorChoice {
  id: string;
  enabled: boolean;
  capabilities?: readonly string[];
  exclusiveCapabilities?: readonly string[];
}

export function enabledConnectors<T extends { enabled: boolean }>(connectors: readonly T[]): T[] {
  return connectors.filter((c) => c.enabled);
}

/** First enabled connector id, or "" when none is enabled. */
export function firstEnabledHarness(connectors: readonly ConnectorChoice[]): string {
  return connectors.find((c) => c.enabled)?.id ?? "";
}

/** Keeps the current selection while it is still an enabled connector; otherwise falls back to the first enabled one. */
export function resolveHarnessSelection(current: string, connectors: readonly ConnectorChoice[]): string {
  if (current && connectors.some((c) => c.enabled && c.id === current)) return current;
  return firstEnabledHarness(connectors);
}

/** Generic, optional focus suggestions. "Emulador" only shows up when an enabled connector declares an emulator capability. */
export const GENERIC_FOCUS_PRESETS = ["Back", "Front", "API", "Incidente", "Obs", "Review", "Docs", "Testes"];

export function focusPresets(connectors: readonly ConnectorChoice[]): string[] {
  const hasEmulator = connectors.some(
    (c) => c.enabled && [...(c.capabilities ?? []), ...(c.exclusiveCapabilities ?? [])].some((cap) => /emulat/i.test(cap)),
  );
  if (!hasEmulator) return [...GENERIC_FOCUS_PRESETS];
  const out = [...GENERIC_FOCUS_PRESETS];
  out.splice(out.indexOf("Review") + 1, 0, "Emulador");
  return out;
}

/** Chat example for creating a pipe, naming only enabled connectors (generic when none is enabled). */
export function pipeChatExample(connectors: readonly ConnectorChoice[]): string {
  const ids = enabledConnectors(connectors).map((c) => c.id);
  if (!ids.length) return "criar pipe Release: Codar, Revisar, Publicar com gate";
  const stages = ["Codar", "Revisar", "Publicar"];
  return "criar pipe Release: " + stages.map((name, i) => name + " @" + ids[i % ids.length]).join(", ") + " com gate";
}
