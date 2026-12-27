import type { Capability, ConnectorInfo, HarnessConnector } from "./types.js";
import type { CanonicalEvent } from "./hooks.js";

export const CANONICAL_EVENTS: CanonicalEvent[] = ["sessionStart", "postToolUse", "postToolUseFailure", "preCompact", "stop", "handoff"];

export class RoutingError extends Error {}

/** Where a connector came from: code, butler-office.config.yaml, the brain folder, or registered at runtime. */
export type ConnectorOrigin = "builtin" | "config" | "brain" | "runtime";

export interface RouteDecision {
  connector: HarnessConnector;
  reason: string;
}

/**
 * Holds every pluggable harness connector. Connectors can be registered,
 * unregistered and toggled at runtime; exclusive capabilities are routed to
 * their owner automatically.
 */
export class ConnectorRegistry {
  private readonly connectors = new Map<string, HarnessConnector>();
  private readonly disabled = new Set<string>();
  private readonly origins = new Map<string, ConnectorOrigin>();

  /** Registers a connector. origin "builtin" = shipped in code; others are declarative (zero-code). */
  register(connector: HarnessConnector, origin: ConnectorOrigin = "builtin"): this {
    if (this.connectors.has(connector.id)) throw new Error("Connector already registered: " + connector.id);
    for (const cap of connector.exclusiveCapabilities) {
      const owner = this.exclusiveOwner(cap);
      if (owner) throw new Error("Capability " + cap + " is already exclusive to " + owner.id);
    }
    this.connectors.set(connector.id, connector);
    this.origins.set(connector.id, origin);
    return this;
  }

  unregister(id: string): boolean {
    this.disabled.delete(id);
    this.origins.delete(id);
    return this.connectors.delete(id);
  }

  origin(id: string): ConnectorOrigin | undefined {
    return this.origins.get(id);
  }

  isBuiltin(id: string): boolean {
    return this.origins.get(id) === "builtin";
  }

  get(id: string): HarnessConnector | undefined {
    return this.connectors.get(id);
  }

  list(): HarnessConnector[] {
    return [...this.connectors.values()];
  }

  isEnabled(id: string): boolean {
    return this.connectors.has(id) && !this.disabled.has(id);
  }

  setEnabled(id: string, enabled: boolean): void {
    if (!this.connectors.has(id)) throw new Error("Unknown connector: " + id);
    if (enabled) this.disabled.delete(id);
    else this.disabled.add(id);
  }

  /** Enabled connectors that declare a capability. */
  findByCapability(cap: Capability): HarnessConnector[] {
    return this.list().filter((c) => this.isEnabled(c.id) && c.capabilities.includes(cap));
  }

  exclusiveOwner(cap: Capability): HarnessConnector | undefined {
    return this.list().find((c) => c.exclusiveCapabilities.includes(cap));
  }

  /**
   * Picks the harness for a task.
   * 1. Exclusive capabilities always win (e.g. mobile_emulator -> nitro).
   * 2. Otherwise a preferred harness is honoured if it is enabled and capable.
   * 3. Otherwise the first enabled connector covering every requested capability.
   */
  route(capabilities: Capability[], preferred?: string): RouteDecision {
    const exclusiveOwners = new Set<HarnessConnector>();
    for (const cap of capabilities) {
      const owner = this.exclusiveOwner(cap);
      if (owner) exclusiveOwners.add(owner);
    }
    if (exclusiveOwners.size > 1) {
      throw new RoutingError("Capabilities belong to different exclusive owners: " + [...exclusiveOwners].map((c) => c.id).join(", "));
    }
    if (exclusiveOwners.size === 1) {
      const owner = [...exclusiveOwners][0]!;
      if (!this.isEnabled(owner.id)) throw new RoutingError(owner.id + " owns an exclusive capability but is disabled");
      const caps = capabilities.filter((c) => owner.exclusiveCapabilities.includes(c));
      return { connector: owner, reason: "exclusivo: " + caps.join(", ") + " → " + owner.id };
    }
    const covers = (c: HarnessConnector) => capabilities.every((cap) => c.capabilities.includes(cap));
    if (preferred) {
      const p = this.get(preferred);
      if (p && this.isEnabled(p.id) && covers(p)) return { connector: p, reason: "preferido: " + p.id };
    }
    const match = this.list().find((c) => this.isEnabled(c.id) && covers(c));
    if (!match) throw new RoutingError("No enabled connector covers: " + capabilities.join(", "));
    return { connector: match, reason: "capacidade: " + (capabilities.join(", ") || "geral") + " → " + match.id };
  }

  info(id: string): ConnectorInfo | undefined {
    const c = this.get(id);
    if (!c) return undefined;
    return {
      id: c.id,
      name: c.name,
      cliCommand: c.cliCommand,
      capabilities: c.capabilities,
      exclusiveCapabilities: c.exclusiveCapabilities,
      avatar: c.avatar,
      enabled: this.isEnabled(c.id),
      hookFile: c.hookFile,
      origin: this.origins.get(c.id) ?? "builtin",
      custom: (this.origins.get(c.id) ?? "builtin") !== "builtin",
      nativeHookEvents: CANONICAL_EVENTS.filter((ev) => c.hookMode(ev) === "native"),
    };
  }
}
