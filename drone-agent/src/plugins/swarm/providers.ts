/**
 * Persona and skill providers and writers for the swarm plugin.
 *
 * These register with the persona and skills broker plugins to make
 * beacon/coordinator-scoped personas and skills available to the agent.
 */

import type {
  DroneMacroDefinition,
  DroneMacroProvider,
  DroneMacrosCapability,
  DronePersonaCapability,
  DronePersonaProvider,
  DronePersonaWriter,
  DroneSkillDefinition,
  DroneSkillProvider,
  DroneSkillsCapability,
  DroneSkillWriter,
  DroneOwnedSkillWriter,
} from 'drone-core';
import {
  PRECEDENCE_COORDINATOR,
  PRECEDENCE_SWARM,
  parseMacroFile,
  skillStorageKey,
} from 'drone-core';
import { parsePersonaMd } from '../persona/loader.js';
import { findSkillByPublicId } from '../skills/keying.js';
import type { SwarmContext } from './context.js';
import { parsePersonaFrontmatter } from 'drone-common';

// The beacon /skills endpoint returns the persisted Skill shape (which
// carries a `scope` field) rather than a DroneSkillDefinition. Keep the
// wire type honest so `scope` is typed instead of cast through `any`.
interface BeaconSkill extends Omit<DroneSkillDefinition, 'personaId'> {
  scope: 'local' | 'coordinator';
  personaId?: string | null;
}

interface BeaconMacro {
  id: string;
  description: string;
  body: string;
  scope: 'local' | 'coordinator';
}

/**
 * Read a server error body and format it as a suffix for a thrown error, so a
 * frontmatter diagnostic from the beacon or coordinator reaches the caller.
 * Returns an empty string when the body is absent or not JSON.
 */
async function serverErrorDetail(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body?.error === 'string' && body.error.length > 0) {
      return `: ${body.error}`;
    }
  } catch {
    // Not JSON — fall through.
  }
  return '';
}

/**
 * Reload personas and skills from the beacon, splitting by scope.
 */
export async function reloadFromBeacon(ctx: SwarmContext): Promise<void> {
  const { baseUrl, registration } = ctx;
  try {
    const personasResp = await ctx.fetch(`${baseUrl}/personas`);
    if (!personasResp.ok) {
      throw new Error(`Failed to fetch personas: ${personasResp.status}`);
    }
    const rawPersonas = (await personasResp.json()) as Array<{
      id: string;
      name: string;
      description: string;
      systemPrompt: string;
      scope: string;
    }>;
    ctx.beaconPersonas = new Map();
    ctx.coordinatorPersonas = new Map();

    for (const p of rawPersonas) {
      const parsed = parsePersonaFrontmatter(p.systemPrompt);
      if (!parsed.valid) {
        registration.logger.warn(
          `Skipping persona "${p.id}" from beacon: ${parsed.diagnostics[0]?.message ?? 'invalid frontmatter'}`
        );
        continue;
      }
      // Parse the .md content to extract all rich fields
      const definition = parsePersonaMd(p.id, p.systemPrompt);
      // Preserve the scope from the DB, not from the .md frontmatter
      definition.scope = p.scope === 'coordinator' ? 'coordinator' : 'beacon';

      if (p.scope === 'coordinator') {
        ctx.coordinatorPersonas.set(p.id, definition);
      } else {
        ctx.beaconPersonas.set(p.id, definition);
      }
    }

    const skillsResp = await ctx.fetch(`${baseUrl}/skills`);
    if (!skillsResp.ok) {
      throw new Error(`Failed to fetch skills: ${skillsResp.status}`);
    }
    const skillsData = (await skillsResp.json()) as BeaconSkill[];
    ctx.beaconSkills = new Map();
    ctx.coordinatorSkills = new Map();

    for (const s of skillsData) {
      const definition: DroneSkillDefinition = {
        ...s,
        personaId: s.personaId ?? undefined,
      };
      const key = skillStorageKey(definition.personaId, definition.id);
      if (s.scope === 'coordinator') {
        ctx.coordinatorSkills.set(key, definition);
      } else {
        ctx.beaconSkills.set(key, definition);
      }
    }

    registration.logger.info(
      `Loaded ${ctx.beaconPersonas.size} beacon + ${ctx.coordinatorPersonas.size} coordinator personas`
    );
    registration.logger.info(
      `Loaded ${ctx.beaconSkills.size} beacon + ${ctx.coordinatorSkills.size} coordinator skills`
    );
  } catch (err) {
    registration.logger.error(`Failed to reload from beacon: ${err}`);
  }
}

/**
 * Create and register persona providers and writers with the persona broker.
 */
export function registerPersonaProviders(
  ctx: SwarmContext,
  personaCap: DronePersonaCapability
): void {
  const beaconPersonaProvider: DronePersonaProvider = {
    id: 'swarm-persona-beacon',
    precedence: PRECEDENCE_SWARM,
    getPersonas: () => Array.from(ctx.beaconPersonas.values()),
    getPersona: (id: string) => ctx.beaconPersonas.get(id),
    reloadPersonas: () => reloadFromBeacon(ctx),
  };

  const coordinatorPersonaProvider: DronePersonaProvider = {
    id: 'swarm-persona-coordinator',
    precedence: PRECEDENCE_COORDINATOR,
    getPersonas: () => Array.from(ctx.coordinatorPersonas.values()),
    getPersona: (id: string) => ctx.coordinatorPersonas.get(id),
    reloadPersonas: () => reloadFromBeacon(ctx),
  };

  personaCap.registerProvider(beaconPersonaProvider);
  personaCap.registerProvider(coordinatorPersonaProvider);

  // ── Persona writers ────────────────────────────────────────────
  const beaconPersonaWriter: DronePersonaWriter = {
    id: 'swarm-persona-beacon',
    scope: 'beacon',
    label: 'Beacon (swarm-wide, local hub)',
    exists: async (id: string) => {
      try {
        const res = await ctx.fetch(`${ctx.baseUrl}/personas/${id}`);
        return res.ok;
      } catch {
        return false;
      }
    },
    writePersona: async (id: string, content: string) => {
      const res = await ctx.fetch(`${ctx.baseUrl}/personas`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id,
          systemPrompt: content,
        }),
      });
      if (!res.ok) {
        throw new Error(
          `Failed to write persona to beacon: ${res.status}${await serverErrorDetail(res)}`
        );
      }
      return { filePath: `${ctx.baseUrl}/personas/${id}` };
    },
  };
  personaCap.registerWriter(beaconPersonaWriter);

  const coordinatorPersonaWriter: DronePersonaWriter = {
    id: 'swarm-persona-coordinator',
    scope: 'coordinator',
    label: 'Coordinator (global swarm hub)',
    exists: async (id: string) => {
      try {
        const res = await ctx.fetch(`${ctx.baseUrl}/personas/${id}`);
        return res.ok;
      } catch {
        return false;
      }
    },
    writePersona: async (id: string, content: string) => {
      const res = await ctx.fetch(`${ctx.baseUrl}/personas`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id,
          systemPrompt: content,
          scope: 'coordinator',
        }),
      });
      if (!res.ok) {
        throw new Error(
          `Failed to write persona to coordinator: ${res.status}${await serverErrorDetail(res)}`
        );
      }
      return { filePath: `${ctx.baseUrl}/personas/${id}` };
    },
  };
  personaCap.registerWriter(coordinatorPersonaWriter);
}

/**
 * Create and register skill providers and writers with the skills broker.
 */
export function registerSkillProviders(
  ctx: SwarmContext,
  skillsCap: DroneSkillsCapability
): void {
  const beaconSkillProvider: DroneSkillProvider = {
    id: 'swarm-skill-beacon',
    precedence: PRECEDENCE_SWARM,
    getSkills: () => Array.from(ctx.beaconSkills.values()),
    getSkill: (id: string) => findSkillByPublicId(ctx.beaconSkills, id),
    reloadSkills: () => reloadFromBeacon(ctx),
  };

  const coordinatorSkillProvider: DroneSkillProvider = {
    id: 'swarm-skill-coordinator',
    precedence: PRECEDENCE_COORDINATOR,
    getSkills: () => Array.from(ctx.coordinatorSkills.values()),
    getSkill: (id: string) => findSkillByPublicId(ctx.coordinatorSkills, id),
    reloadSkills: () => reloadFromBeacon(ctx),
  };

  skillsCap.registerProvider(beaconSkillProvider);
  skillsCap.registerProvider(coordinatorSkillProvider);

  // ── Skill writers ─────────────────────────────────────────────
  const beaconSkillWriter: DroneSkillWriter = {
    id: 'swarm-skill-beacon',
    scope: 'beacon',
    label: 'Beacon (swarm-wide, local hub)',
    exists: async (id: string) => {
      try {
        const res = await ctx.fetch(`${ctx.baseUrl}/skills/${id}`);
        return res.ok;
      } catch {
        return false;
      }
    },
    writeSkill: async (id: string, content: string) => {
      const res = await ctx.fetch(`${ctx.baseUrl}/skills`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id,
          name: id,
          description: '',
          trigger: '',
          body: content,
        }),
      });
      if (!res.ok) {
        throw new Error(`Failed to write skill to beacon: ${res.status}`);
      }
      return { filePath: `${ctx.baseUrl}/skills/${id}` };
    },
  };
  skillsCap.registerWriter(beaconSkillWriter);

  const beaconOwnedSkillWriter: DroneOwnedSkillWriter = {
    id: 'swarm-owned-skill-beacon',
    scope: 'beacon',
    labelFor: personaId =>
      `Owned by persona "${personaId}" (beacon-local, swarm hub)`,
    exists: async (personaId: string, id: string) => {
      try {
        const res = await ctx.fetch(
          `${ctx.baseUrl}/personas/${encodeURIComponent(personaId)}/skills`
        );
        if (!res.ok) return false;
        const rows = (await res.json()) as BeaconSkill[];
        return rows.some(s => s.id === id);
      } catch {
        return false;
      }
    },
    writeSkill: async (personaId: string, id: string, content: string) => {
      const res = await ctx.fetch(
        `${ctx.baseUrl}/personas/${encodeURIComponent(personaId)}/skills`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id,
            name: id,
            description: '',
            trigger: '',
            body: content,
          }),
        }
      );
      if (!res.ok) {
        throw new Error(`Failed to write owned skill to beacon: ${res.status}`);
      }
      return {
        filePath: `${ctx.baseUrl}/personas/${personaId}/skills/${id}`,
      };
    },
  };
  skillsCap.registerOwnedWriter(beaconOwnedSkillWriter);

  const coordinatorSkillWriter: DroneSkillWriter = {
    id: 'swarm-skill-coordinator',
    scope: 'coordinator',
    label: 'Coordinator (global swarm hub)',
    exists: async (id: string) => {
      try {
        const res = await ctx.fetch(`${ctx.baseUrl}/skills/${id}`);
        return res.ok;
      } catch {
        return false;
      }
    },
    writeSkill: async (id: string, content: string) => {
      const res = await ctx.fetch(`${ctx.baseUrl}/skills`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id,
          name: id,
          description: '',
          trigger: '',
          body: content,
          scope: 'coordinator',
        }),
      });
      if (!res.ok) {
        throw new Error(`Failed to write skill to coordinator: ${res.status}`);
      }
      return { filePath: `${ctx.baseUrl}/skills/${id}` };
    },
  };
  skillsCap.registerWriter(coordinatorSkillWriter);

  const coordinatorOwnedSkillWriter: DroneOwnedSkillWriter = {
    id: 'swarm-owned-skill-coordinator',
    scope: 'coordinator',
    labelFor: personaId =>
      `Owned by persona "${personaId}" (coordinator, global swarm hub)`,
    exists: async (personaId: string, id: string) => {
      try {
        const res = await ctx.fetch(
          `${ctx.baseUrl}/coordinator/personas/${encodeURIComponent(personaId)}/skills`
        );
        if (!res.ok) return false;
        const rows = (await res.json()) as BeaconSkill[];
        return rows.some(s => s.id === id);
      } catch {
        return false;
      }
    },
    writeSkill: async (personaId: string, id: string, content: string) => {
      const res = await ctx.fetch(
        `${ctx.baseUrl}/coordinator/personas/${encodeURIComponent(personaId)}/skills`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id,
            name: id,
            description: '',
            trigger: '',
            body: content,
          }),
        }
      );
      if (!res.ok) {
        throw new Error(
          `Failed to write owned skill to coordinator: ${res.status}`
        );
      }
      return {
        filePath: `${ctx.baseUrl}/coordinator/personas/${personaId}/skills/${id}`,
      };
    },
  };
  skillsCap.registerOwnedWriter(coordinatorOwnedSkillWriter);
}

/**
 * Reload macros from the beacon, splitting rows by scope into the
 * beacon-local and coordinator maps. An invalid body is skipped with a
 * warning; the other rows still load.
 */
async function reloadMacrosFromBeacon(ctx: SwarmContext): Promise<void> {
  try {
    const res = await ctx.fetch(`${ctx.baseUrl}/macros`);
    if (!res.ok) {
      ctx.registration.logger.error(
        `Failed to load macros from beacon: ${res.status}`
      );
      return;
    }
    const rows = (await res.json()) as BeaconMacro[];
    const beacon = new Map<string, DroneMacroDefinition>();
    const coordinator = new Map<string, DroneMacroDefinition>();
    for (const row of rows) {
      let definition: DroneMacroDefinition;
      try {
        definition = parseMacroFile(row.body, `beacon:${row.id}`);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        ctx.registration.logger.warn(
          `Skipping invalid macro "${row.id}" from beacon: ${message}`
        );
        continue;
      }
      if (row.scope === 'coordinator') {
        definition.source = 'coordinator';
        coordinator.set(definition.command, definition);
      } else {
        definition.source = 'beacon';
        beacon.set(definition.command, definition);
      }
    }
    ctx.beaconMacros = beacon;
    ctx.coordinatorMacros = coordinator;
  } catch (err) {
    ctx.registration.logger.error(`Failed to load macros from beacon: ${err}`);
  }
}

/**
 * Create and register macro providers with the macros broker.
 * Both providers pull from the same beacon fetch; the broker's precedence
 * ladder resolves conflicts.
 */
export function registerMacroProviders(
  ctx: SwarmContext,
  macrosCap: DroneMacrosCapability
): void {
  const beaconMacroProvider: DroneMacroProvider = {
    id: 'swarm-macro-beacon',
    precedence: PRECEDENCE_SWARM,
    getMacros: () => [...ctx.beaconMacros.values()],
    getMacro: command => ctx.beaconMacros.get(command),
    reloadMacros: () => reloadMacrosFromBeacon(ctx),
  };
  const coordinatorMacroProvider: DroneMacroProvider = {
    id: 'swarm-macro-coordinator',
    precedence: PRECEDENCE_COORDINATOR,
    getMacros: () => [...ctx.coordinatorMacros.values()],
    getMacro: command => ctx.coordinatorMacros.get(command),
    reloadMacros: () => reloadMacrosFromBeacon(ctx),
  };
  macrosCap.registerProvider(beaconMacroProvider);
  macrosCap.registerProvider(coordinatorMacroProvider);
}
