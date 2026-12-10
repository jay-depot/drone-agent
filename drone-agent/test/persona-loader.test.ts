import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearRejectedPersonas,
  getRejectedPersonas,
  loadPersonas,
  loadPersonasFromDir,
  parsePersonaMd,
} from '../src/plugins/persona/loader.js';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import os from 'node:os';

async function withProjectDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), 'drone-personas-'));
  try {
    vi.spyOn(os, 'homedir').mockReturnValue(path.join(dir, 'fake-home'));
    return await fn(dir);
  } finally {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  }
}

/** Helper: create a persona subdirectory with a persona.md file. */
async function writePersona(
  personaDir: string,
  id: string,
  content: string
): Promise<void> {
  const subDir = path.join(personaDir, id);
  await mkdir(subDir, { recursive: true });
  await writeFile(path.join(subDir, 'persona.md'), content, 'utf-8');
}

describe('loadPersonas — scope field', () => {
  it('sets scope to "user" for personas in the user directory', async () => {
    await withProjectDir(async dir => {
      const userPersonaDir = path.join(
        os.homedir(),
        '.drone-agent',
        'personas'
      );
      await mkdir(userPersonaDir, { recursive: true });
      await writePersona(userPersonaDir, 'coder', '---\nname: Coder\n---\n');

      const personas = await loadPersonas(dir);
      expect(personas.get('coder')?.scope).toBe('user');
    });
  });

  it('sets scope to "project" for personas in the project directory', async () => {
    await withProjectDir(async dir => {
      const projectPersonaDir = path.join(dir, '.drone-agent', 'personas');
      await mkdir(projectPersonaDir, { recursive: true });
      await writePersona(
        projectPersonaDir,
        'reviewer',
        '---\nname: Reviewer\n---\n'
      );

      const personas = await loadPersonas(dir);
      expect(personas.get('reviewer')?.scope).toBe('project');
    });
  });

  it('project persona overrides user persona but keeps project scope', async () => {
    await withProjectDir(async dir => {
      const userPersonaDir = path.join(
        os.homedir(),
        '.drone-agent',
        'personas'
      );
      await mkdir(userPersonaDir, { recursive: true });
      await writePersona(
        userPersonaDir,
        'shared',
        '---\nname: Shared User\n---\n'
      );

      const projectPersonaDir = path.join(dir, '.drone-agent', 'personas');
      await mkdir(projectPersonaDir, { recursive: true });
      await writePersona(
        projectPersonaDir,
        'shared',
        '---\nname: Shared Project\n---\n'
      );

      const personas = await loadPersonas(dir);
      const p = personas.get('shared');
      expect(p?.name).toBe('Shared Project');
      expect(p?.scope).toBe('project');
    });
  });

  it('scope is undefined when parsePersonaMd is called directly (no scope)', () => {
    const p = parsePersonaMd('test', '---\nname: Test\n---\n');
    expect(p.scope).toBeUndefined();
  });
});

describe('loadPersonas — color field', () => {
  it('parses `color:` from persona frontmatter', async () => {
    await withProjectDir(async dir => {
      const personaDir = path.join(dir, '.drone-agent', 'personas');
      await mkdir(personaDir, { recursive: true });
      await writePersona(
        personaDir,
        'researcher',
        [
          '---',
          'name: Researcher',
          'description: investigative',
          'color: cyan',
          '---',
          'You investigate thoroughly.',
          '',
        ].join('\n')
      );

      const personas = await loadPersonas(dir);
      expect(personas.size).toBe(1);
      const p = personas.get('researcher');
      expect(p?.uiColor).toBe('cyan');
    });
  });

  it('parses hex colors', async () => {
    await withProjectDir(async dir => {
      const personaDir = path.join(dir, '.drone-agent', 'personas');
      await mkdir(personaDir, { recursive: true });
      await writePersona(
        personaDir,
        'reviewer',
        '---\nname: Reviewer\ncolor: "#ff8800"\n---\n'
      );

      const personas = await loadPersonas(dir);
      expect(personas.get('reviewer')?.uiColor).toBe('#ff8800');
    });
  });

  it('accepts `uiColor` and `tint` aliases', async () => {
    await withProjectDir(async dir => {
      const personaDir = path.join(dir, '.drone-agent', 'personas');
      await mkdir(personaDir, { recursive: true });
      await writePersona(personaDir, 'a', '---\nuiColor: red\n---\n');
      await writePersona(personaDir, 'b', '---\ntint: magenta\n---\n');

      const personas = await loadPersonas(dir);
      expect(personas.get('a')?.uiColor).toBe('red');
      expect(personas.get('b')?.uiColor).toBe('magenta');
    });
  });

  it('leaves uiColor undefined when the persona omits the field', async () => {
    await withProjectDir(async dir => {
      const personaDir = path.join(dir, '.drone-agent', 'personas');
      await mkdir(personaDir, { recursive: true });
      await writePersona(personaDir, 'plain', '---\nname: Plain\n---\n');

      const personas = await loadPersonas(dir);
      expect(personas.get('plain')?.uiColor).toBeUndefined();
    });
  });
});

describe('loadPersonas — skills field', () => {
  it('parses `skills:` from persona frontmatter as allowedSkills', async () => {
    await withProjectDir(async dir => {
      const personaDir = path.join(dir, '.drone-agent', 'personas');
      await mkdir(personaDir, { recursive: true });
      await writePersona(
        personaDir,
        'expert',
        [
          '---',
          'name: Expert',
          'description: domain expert',
          'skills:',
          '  - code-review',
          '  - security-audit',
          '---',
          'You are an expert.',
          '',
        ].join('\n')
      );

      const personas = await loadPersonas(dir);
      expect(personas.size).toBe(1);
      const p = personas.get('expert');
      expect(p?.allowedSkills).toEqual(['code-review', 'security-audit']);
    });
  });

  it('leaves allowedSkills undefined when the persona omits the field', async () => {
    await withProjectDir(async dir => {
      const personaDir = path.join(dir, '.drone-agent', 'personas');
      await mkdir(personaDir, { recursive: true });
      await writePersona(personaDir, 'plain', '---\nname: Plain\n---\n');

      const personas = await loadPersonas(dir);
      expect(personas.get('plain')?.allowedSkills).toBeUndefined();
    });
  });
});

describe('loadPersonas — tools field', () => {
  it('parses `tools:` from persona frontmatter as allowedTools', async () => {
    await withProjectDir(async dir => {
      const personaDir = path.join(dir, '.drone-agent', 'personas');
      await mkdir(personaDir, { recursive: true });
      await writePersona(
        personaDir,
        'restricted',
        [
          '---',
          'name: Restricted',
          'tools:',
          '  - exec__*',
          '  - file__*',
          '  - !exec__run',
          '---',
          '',
        ].join('\n')
      );

      const personas = await loadPersonas(dir);
      expect(personas.size).toBe(1);
      const p = personas.get('restricted');
      expect(p?.allowedTools).toEqual(['exec__*', 'file__*', '!exec__run']);
    });
  });

  it('leaves allowedTools undefined when the persona omits the field', async () => {
    await withProjectDir(async dir => {
      const personaDir = path.join(dir, '.drone-agent', 'personas');
      await mkdir(personaDir, { recursive: true });
      await writePersona(personaDir, 'plain', '---\nname: Plain\n---\n');

      const personas = await loadPersonas(dir);
      expect(personas.get('plain')?.allowedTools).toBeUndefined();
    });
  });
});

describe('loadPersonas — premountedTools field', () => {
  it('parses the nested map into Record<string, string[]>', async () => {
    await withProjectDir(async dir => {
      const personaDir = path.join(dir, '.drone-agent', 'personas');
      await mkdir(personaDir, { recursive: true });
      await writePersona(
        personaDir,
        'auto',
        [
          '---',
          'name: Auto',
          'premountedTools:',
          '  file:',
          '    - read',
          '    - list',
          '    - apply_diff',
          '  git:',
          '    - commit',
          '---',
          '',
        ].join('\n')
      );

      const personas = await loadPersonas(dir);
      expect(personas.size).toBe(1);
      const p = personas.get('auto');
      expect(p?.premountedTools).toEqual({
        file: ['read', 'list', 'apply_diff'],
        git: ['commit'],
      });
    });
  });

  it('leaves premountedTools undefined when the persona omits the field', async () => {
    await withProjectDir(async dir => {
      const personaDir = path.join(dir, '.drone-agent', 'personas');
      await mkdir(personaDir, { recursive: true });
      await writePersona(personaDir, 'plain', '---\nname: Plain\n---\n');

      const personas = await loadPersonas(dir);
      expect(personas.get('plain')?.premountedTools).toBeUndefined();
    });
  });

  it('coexists with tools, skills, and fragments in one file', async () => {
    await withProjectDir(async dir => {
      const personaDir = path.join(dir, '.drone-agent', 'personas');
      await mkdir(personaDir, { recursive: true });
      await writePersona(
        personaDir,
        'combined',
        [
          '---',
          'name: Combined',
          'description: Everything together',
          'fragments:',
          '  - Be concise',
          '  - Use tools often',
          'skills:',
          '  - code-review',
          'tools:',
          '  - file__*',
          '  - !file__delete',
          'premountedTools:',
          '  file:',
          '    - read',
          '  git:',
          '    - commit',
          '    - diff',
          '---',
          'You are a combined persona.',
          '',
        ].join('\n')
      );

      const personas = await loadPersonas(dir);
      const p = personas.get('combined');
      expect(p?.promptFragments).toEqual(['Be concise', 'Use tools often']);
      expect(p?.allowedSkills).toEqual(['code-review']);
      expect(p?.allowedTools).toEqual(['file__*', '!file__delete']);
      expect(p?.premountedTools).toEqual({
        file: ['read'],
        git: ['commit', 'diff'],
      });
      expect(p?.systemPromptOverride).toBe('You are a combined persona.');
    });
  });

  it('parses plugin ids containing hyphens and does not leak their tools into neighbours', async () => {
    await withProjectDir(async dir => {
      const personaDir = path.join(dir, '.drone-agent', 'personas');
      await mkdir(personaDir, { recursive: true });
      await writePersona(
        personaDir,
        'hyphenated',
        [
          '---',
          'name: Hyphenated',
          'premountedTools:',
          '  file:',
          '    - read',
          '  self-improvement:',
          '    - insight',
          '    - principle',
          '    - mark_examined',
          '  lsp:',
          '    - inspect',
          '---',
          '',
        ].join('\n')
      );

      const personas = await loadPersonas(dir);
      const p = personas.get('hyphenated');
      // The hyphenated plugin id must survive with exactly its own tools...
      expect(p?.premountedTools).toEqual({
        file: ['read'],
        'self-improvement': ['insight', 'principle', 'mark_examined'],
        lsp: ['inspect'],
      });
      // ...and must not leak into the keys around it.
      expect(p?.premountedTools?.file).toEqual(['read']);
      expect(p?.premountedTools?.lsp).toEqual(['inspect']);
    });
  });
});

describe('loadPersonasFromDir — frontmatter validation', () => {
  beforeEach(() => {
    clearRejectedPersonas();
  });

  it('refuses a persona with an unclosed frontmatter fence', async () => {
    await withProjectDir(async dir => {
      const personaDir = path.join(dir, '.drone-agent', 'personas');
      await mkdir(personaDir, { recursive: true });
      await writePersona(
        personaDir,
        'broken',
        [
          '---',
          'name: Broken',
          'tools:',
          '  - file__*',
          'Body with no close',
        ].join('\n')
      );

      const logger = {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
      };
      const loaded = await loadPersonasFromDir(personaDir, 'project', logger);
      expect(loaded).toEqual([]);
      const rejected = getRejectedPersonas();
      expect(rejected).toHaveLength(1);
      expect(rejected[0].id).toBe('broken');
      expect(rejected[0].scope).toBe('project');
      expect(rejected[0].reason).toContain('Frontmatter opens');
      expect(logger.warn).toHaveBeenCalledTimes(1);
    });
  });

  it('still loads a bare persona with no frontmatter', async () => {
    await withProjectDir(async dir => {
      const personaDir = path.join(dir, '.drone-agent', 'personas');
      await mkdir(personaDir, { recursive: true });
      await writePersona(personaDir, 'plain', 'You are plain.');

      const loaded = await loadPersonasFromDir(personaDir, 'project');
      expect(loaded).toHaveLength(1);
      expect(loaded[0].systemPromptOverride).toBe('You are plain.');
      expect(getRejectedPersonas()).toEqual([]);
    });
  });

  it('clears prior refusals for the same scope on reload', async () => {
    await withProjectDir(async dir => {
      const personaDir = path.join(dir, '.drone-agent', 'personas');
      await mkdir(personaDir, { recursive: true });
      await writePersona(personaDir, 'broken', '---\nname: Broken\nBody');
      await loadPersonasFromDir(personaDir, 'project');
      expect(getRejectedPersonas()).toHaveLength(1);

      await loadPersonasFromDir(personaDir, 'project');
      expect(getRejectedPersonas()).toHaveLength(1);
    });
  });
});
