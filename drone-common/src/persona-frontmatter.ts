/**
 * The single implementation of the persona frontmatter rule.
 *
 * A persona `.md` file holds YAML frontmatter that sets the tool allowlist, the
 * tool-call limit, the prompt fragments, and the premounted tools. The runtime
 * loader (drone-agent) and the swarm metadata deriver (drone-swarm-common) both
 * read this frontmatter; this module is the one parser they share. There is no
 * second copy of the regular expression anywhere else.
 *
 * The parser is pure: it reads a string and reports what it found. It never
 * throws and never touches the filesystem, so a browser bundle can call it.
 */

export type PersonaFrontmatterSeverity = 'error' | 'warning';

export type PersonaFrontmatterDiagnosticCode =
  | 'unclosed-frontmatter'
  | 'duplicate-key'
  | 'invalid-tool-call-limit';

export type PersonaFrontmatterDiagnostic = {
  severity: PersonaFrontmatterSeverity;
  code: PersonaFrontmatterDiagnosticCode;
  key?: string;
  message: string;
};

export type PersonaFrontmatterFields = {
  name?: string;
  description?: string;
  uiColor?: string;
  toolCallLimit?: number;
  allowedTools?: string[];
  allowedSkills?: string[];
  promptFragments?: string[];
  premountedTools?: Record<string, string[]>;
};

export type PersonaFrontmatterResult = {
  valid: boolean;
  diagnostics: PersonaFrontmatterDiagnostic[];
  fields: PersonaFrontmatterFields;
  body: string;
};

/**
 * The leading fence, the frontmatter block, the closing fence, and the body.
 * The lazy `[\s\S]*?` stops at the first `\n---`, so the closing fence ends the
 * frontmatter. `\n?` tolerates a closing fence that ends the file.
 */
const FRONTMATTER_RE = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/;

const stripQuotes = (raw: string): string =>
  raw.replace(/^'(.*)'$/, '$1').replace(/^"(.*)"$/, '$1');

export function parsePersonaFrontmatter(
  content: string
): PersonaFrontmatterResult {
  const match = content.match(FRONTMATTER_RE);
  if (!match) {
    if (content.startsWith('---\n')) {
      return {
        valid: false,
        diagnostics: [
          {
            severity: 'error',
            code: 'unclosed-frontmatter',
            message:
              'Frontmatter opens with "---" but never closes with a matching "---" line; the persona fields cannot be read.',
          },
        ],
        fields: {},
        body: '',
      };
    }
    return { valid: true, diagnostics: [], fields: {}, body: content };
  }

  const rawFrontmatter = match[1];
  const body = match[2];

  const fields: PersonaFrontmatterFields = {};
  const diagnostics: PersonaFrontmatterDiagnostic[] = [];
  const seenKeys = new Set<string>();

  let currentArrayKey: 'fragments' | 'skills' | 'tools' | null = null;
  let arrayValues: string[] = [];
  let inPremountMode = false;
  let currentPremountPlugin: string | null = null;
  let premountValues: string[] = [];
  const premountMap: Record<string, string[]> = {};

  /**
   * Flush the pending flat array. A trailing array (one the file ends on) is
   * only recorded when it holds at least one item; an array ended by a later
   * key is recorded even when empty. This mirrors the historical scanner.
   */
  const flushArray = (trailing: boolean): void => {
    if (!currentArrayKey) return;
    if (!trailing || arrayValues.length > 0) {
      if (currentArrayKey === 'fragments') {
        fields.promptFragments = [...arrayValues];
      } else if (currentArrayKey === 'skills') {
        fields.allowedSkills = [...arrayValues];
      } else {
        fields.allowedTools = [...arrayValues];
      }
    }
    currentArrayKey = null;
    arrayValues = [];
  };

  const flushPremount = (): void => {
    if (!currentPremountPlugin) return;
    premountMap[currentPremountPlugin] = [...premountValues];
    premountValues = [];
    currentPremountPlugin = null;
  };

  for (const line of rawFrontmatter.split('\n')) {
    const arrayItemMatch = line.match(/^\s+-\s+(.+)$/);
    if (arrayItemMatch) {
      if (currentPremountPlugin) {
        premountValues.push(arrayItemMatch[1]);
      } else if (currentArrayKey) {
        arrayValues.push(arrayItemMatch[1]);
      }
      continue;
    }

    flushArray(false);
    flushPremount();

    const kvMatch = line.match(/^(\s*)([\w-]+):\s*(.*)$/);
    if (!kvMatch) continue;

    const indent = kvMatch[1];
    const key = kvMatch[2];
    const value = stripQuotes(kvMatch[3].trim());

    if (inPremountMode && indent.length > 0) {
      currentPremountPlugin = key;
      continue;
    }

    inPremountMode = false;

    if (seenKeys.has(key)) {
      diagnostics.push({
        severity: 'warning',
        code: 'duplicate-key',
        key,
        message: `Duplicate frontmatter key "${key}"; the first value is used and this occurrence is ignored.`,
      });
      continue;
    }
    seenKeys.add(key);

    if (key === 'premountedTools') {
      if (value === '') inPremountMode = true;
    } else if (key === 'name') {
      fields.name = value;
    } else if (key === 'description') {
      fields.description = value;
    } else if (key === 'color' || key === 'uiColor' || key === 'tint') {
      fields.uiColor = value;
    } else if (key === 'fragments') {
      if (value === '') currentArrayKey = 'fragments';
    } else if (key === 'skills') {
      if (value === '') currentArrayKey = 'skills';
    } else if (key === 'tools') {
      if (value === '') currentArrayKey = 'tools';
    } else if (key === 'toolCallLimit') {
      const parsed = Number(value);
      if (Number.isFinite(parsed) && Number.isInteger(parsed) && parsed > 0) {
        fields.toolCallLimit = parsed;
      } else {
        diagnostics.push({
          severity: 'warning',
          code: 'invalid-tool-call-limit',
          key,
          message: `Invalid toolCallLimit "${value}"; expected a positive integer. The limit is not applied.`,
        });
      }
    }
  }

  flushArray(true);
  flushPremount();

  if (Object.keys(premountMap).length > 0) {
    fields.premountedTools = premountMap;
  }

  return { valid: true, diagnostics, fields, body };
}
