import path from 'node:path';
import type {
  DronePersonaCapability,
  DronePersonaDefinition,
  DronePersonaProvider,
  DronePersonaWriter,
  DronePlugin,
  DroneSkillDefinition,
  DroneSkillProvider,
  DroneOwnedSkillWriter,
  DroneSkillsCapability,
} from 'drone-core';
import { PRECEDENCE_PERSONA_PROJECT, PRECEDENCE_PROJECT } from 'drone-core';
import { loadPersonasFromDir } from '../persona/loader.js';
import { loadPersonaOwnedSkills } from '../persona/owned-skills.js';
import { findSkillByPublicId } from '../skills/keying.js';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';

const CONFIG_DIR = '.drone-agent';
const PERSONA_DIR = 'personas';
const SKILLS_DIR = 'skills';

/**
 * Provider id for persona-owned project skills.
 * Used to register/unregister with the skills broker.
 */
const PERSONA_SKILLS_PROVIDER_ID = 'persona-owned-skills-project';

export const personaProviderProjectPlugin: DronePlugin = {
  metadata: {
    id: 'persona-provider-project',
    name: 'Persona Provider (Project)',
    version: '0.1.0',
    description:
      'Loads persona .md files from the project .drone-agent/personas/ directory.',
    defaultEnabled: false,
    dependencies: [{ id: 'persona' }, { id: 'skills', optional: true }],
  },
  register: async registration => {
    const projectDir = process.cwd();
    const personaDir = path.join(projectDir, CONFIG_DIR, PERSONA_DIR);

    let personas = new Map<string, DronePersonaDefinition>();
    // Aggregated map of persona-owned skills, keyed by composite storage key
    // (`<personaId>/<skillId>`) so two personas may own same-named skills.
    let personaSkills = new Map<string, DroneSkillDefinition>();

    // ── Persona provider ─────────────────────────────────────────────
    const provider: DronePersonaProvider = {
      id: 'persona-provider-project',
      precedence: PRECEDENCE_PROJECT,
      getPersonas: () => Array.from(personas.values()),
      getPersona: (id: string) => personas.get(id),
      reloadPersonas: async () => {
        const loaded = await loadPersonasFromDir(
          personaDir,
          'project',
          registration.logger
        );
        personas = new Map(loaded.map(p => [p.id, p]));
        registration.logger.info(
          `reloaded ${personas.size} project persona(s)`
        );

        const skillsCap = registration.request<DroneSkillsCapability>('skills');
        if (skillsCap) {
          skillsCap.unregisterProvider(PERSONA_SKILLS_PROVIDER_ID);

          personaSkills = await loadPersonaOwnedSkills(
            personaDir,
            loaded.map(p => p.id),
            { source: 'project', precedence: PRECEDENCE_PERSONA_PROJECT }
          );

          if (personaSkills.size > 0) {
            const personaSkillProvider: DroneSkillProvider = {
              id: PERSONA_SKILLS_PROVIDER_ID,
              precedence: PRECEDENCE_PERSONA_PROJECT,
              getSkills: () => Array.from(personaSkills.values()),
              getSkill: (id: string) => findSkillByPublicId(personaSkills, id),
              reloadSkills: async () => {
                // Skills are reloaded as part of persona reload
              },
            };
            skillsCap.registerProvider(personaSkillProvider);
          }
        }
      },
    };

    // ── Persona writer ───────────────────────────────────────────────
    const writer: DronePersonaWriter = {
      id: 'persona-provider-project',
      scope: 'project',
      label: 'Project (./.drone-agent/personas/<name>/persona.md)',
      exists: async (id: string) => {
        const filePath = path.join(personaDir, id, 'persona.md');
        try {
          await access(filePath, fsConstants.F_OK);
          return true;
        } catch {
          return false;
        }
      },
      writePersona: async (id: string, content: string) => {
        const targetDir = path.join(personaDir, id);
        const filePath = path.join(targetDir, 'persona.md');
        await mkdir(targetDir, { recursive: true });
        await writeFile(filePath, content, 'utf-8');
        return { filePath };
      },
    };

    // ── Owned-skill writer ───────────────────────────────────────────
    const ownedWriter: DroneOwnedSkillWriter = {
      id: PERSONA_SKILLS_PROVIDER_ID,
      scope: 'project',
      labelFor: (personaId: string) =>
        `Owned by persona "${personaId}" (./.drone-agent/personas/${personaId}/skills/)`,
      exists: async (personaId: string, id: string) => {
        const filePath = path.join(
          personaDir,
          personaId,
          SKILLS_DIR,
          `${id}.md`
        );
        try {
          await access(filePath, fsConstants.F_OK);
          return true;
        } catch {
          return false;
        }
      },
      writeSkill: async (personaId: string, id: string, content: string) => {
        const skillsDir = path.join(personaDir, personaId, SKILLS_DIR);
        const filePath = path.join(skillsDir, `${id}.md`);
        await mkdir(skillsDir, { recursive: true });
        await writeFile(filePath, content, 'utf-8');
        return { filePath };
      },
    };

    // Register with the persona broker
    const personaCap = registration.request<DronePersonaCapability>('persona');
    if (personaCap) {
      personaCap.registerProvider(provider);
      personaCap.registerWriter(writer);
    } else {
      registration.logger.warn(
        'persona broker not available; project personas will not be loaded'
      );
    }
    const skillsCap = registration.request<DroneSkillsCapability>('skills');
    skillsCap?.registerOwnedWriter(ownedWriter);

    registration.hooks.onPluginsLoaded(async () => {
      await provider.reloadPersonas();
      if (personas.size > 0) {
        registration.logger.info(
          `loaded ${personas.size} project persona(s): ${Array.from(personas.keys()).join(', ')}`
        );
      }
    });
  },
};
