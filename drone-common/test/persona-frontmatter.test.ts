import { describe, expect, it } from 'vitest';
import { parsePersonaFrontmatter } from '../src/index.js';

describe('parsePersonaFrontmatter', () => {
  it('treats bare content as valid with no fields', () => {
    const result = parsePersonaFrontmatter('You are a helper.');
    expect(result.valid).toBe(true);
    expect(result.diagnostics).toEqual([]);
    expect(result.fields).toEqual({});
    expect(result.body).toBe('You are a helper.');
  });

  it('parses well-formed frontmatter and the body is not trimmed', () => {
    const md = [
      '---',
      'name: Coder',
      'description: Focused on implementation',
      'color: cyan',
      'fragments:',
      '  - Prefer TypeScript',
      'skills:',
      '  - code-review',
      'tools:',
      '  - file__*',
      '  - !file__delete',
      'toolCallLimit: 30',
      'premountedTools:',
      '  file:',
      '    - read',
      '    - list',
      '---',
      '\nBody text.\n',
    ].join('\n');

    const result = parsePersonaFrontmatter(md);
    expect(result.valid).toBe(true);
    expect(result.diagnostics).toEqual([]);
    expect(result.fields).toEqual({
      name: 'Coder',
      description: 'Focused on implementation',
      uiColor: 'cyan',
      promptFragments: ['Prefer TypeScript'],
      allowedSkills: ['code-review'],
      allowedTools: ['file__*', '!file__delete'],
      toolCallLimit: 30,
      premountedTools: { file: ['read', 'list'] },
    });
    expect(result.body).toBe('\nBody text.\n');
  });

  it('reports an unclosed fence as a blocking error', () => {
    const md = ['---', 'name: broken', 'tools:', '  - file__*'].join('\n');
    const result = parsePersonaFrontmatter(md);
    expect(result.valid).toBe(false);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0].severity).toBe('error');
    expect(result.diagnostics[0].code).toBe('unclosed-frontmatter');
    expect(result.fields).toEqual({});
    expect(result.body).toBe('');
  });

  it('keeps the first value of a duplicate key and warns', () => {
    const md = [
      '---',
      'name: first',
      'toolCallLimit: 150',
      'toolCallLimit: 50',
      'name: second',
      '---',
      'Body',
    ].join('\n');
    const result = parsePersonaFrontmatter(md);
    expect(result.valid).toBe(true);
    expect(result.fields.name).toBe('first');
    expect(result.fields.toolCallLimit).toBe(150);
    const codes = result.diagnostics.map(d => d.code);
    expect(codes).toEqual(['duplicate-key', 'duplicate-key']);
    expect(result.diagnostics.every(d => d.severity === 'warning')).toBe(true);
    expect(result.diagnostics.map(d => d.key)).toEqual([
      'toolCallLimit',
      'name',
    ]);
  });

  it('drops a non-positive toolCallLimit and warns', () => {
    for (const bad of ['0', '-5', '1.5', 'abc']) {
      const md = ['---', `toolCallLimit: ${bad}`, '---', 'Body'].join('\n');
      const result = parsePersonaFrontmatter(md);
      expect(result.fields.toolCallLimit).toBeUndefined();
      expect(result.diagnostics).toHaveLength(1);
      expect(result.diagnostics[0].code).toBe('invalid-tool-call-limit');
      expect(result.diagnostics[0].severity).toBe('warning');
    }
  });

  it('parses premountedTools nested keys without leaking between plugins', () => {
    const md = [
      '---',
      'premountedTools:',
      '  file:',
      '    - read',
      '  self-improvement:',
      '    - insight',
      '  lsp:',
      '    - inspect',
      '---',
    ].join('\n');
    const result = parsePersonaFrontmatter(md);
    expect(result.fields.premountedTools).toEqual({
      file: ['read'],
      'self-improvement': ['insight'],
      lsp: ['inspect'],
    });
  });

  it('maps color, uiColor, and tint to uiColor', () => {
    expect(
      parsePersonaFrontmatter('---\ncolor: cyan\n---\n').fields.uiColor
    ).toBe('cyan');
    expect(
      parsePersonaFrontmatter('---\nuiColor: red\n---\n').fields.uiColor
    ).toBe('red');
    expect(
      parsePersonaFrontmatter('---\ntint: magenta\n---\n').fields.uiColor
    ).toBe('magenta');
  });

  it('accepts a closing fence that ends the file', () => {
    const md = ['---', 'name: eof', 'description: end of file', '---'].join(
      '\n'
    );
    const result = parsePersonaFrontmatter(md);
    expect(result.valid).toBe(true);
    expect(result.fields.name).toBe('eof');
    expect(result.fields.description).toBe('end of file');
    expect(result.body).toBe('');
  });

  it('sets an explicitly empty value to empty string', () => {
    const md = ['---', 'name: p', 'description:', '---', 'Body'].join('\n');
    const result = parsePersonaFrontmatter(md);
    expect(result.fields.name).toBe('p');
    expect(result.fields.description).toBe('');
  });

  it('reads a value that has leading and trailing spaces', () => {
    const md = ['---', 'name:   Coder   ', '---', 'Body'].join('\n');
    const result = parsePersonaFrontmatter(md);
    expect(result.fields.name).toBe('Coder');
  });

  it('does not capture a whitespace-only bullet as an array item', () => {
    const md = [
      '---',
      'tools:',
      '  - file__*',
      '  - list',
      '  -  ',
      '---',
      'Body',
    ].join('\n');
    const result = parsePersonaFrontmatter(md);
    expect(result.fields.allowedTools).toEqual(['file__*', 'list']);
  });
});
