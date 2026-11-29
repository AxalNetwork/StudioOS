// D9173: check global fetch calls and references passed as default transports.
import { globSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Linter } from 'eslint';

const rule = {
  create(context) {
    function check(node) {
      const call = node.parent;
      const options = call.type === 'CallExpression' && call.callee === node && call.arguments[1];
      const signal = options?.properties?.findLast(property =>
        (property.key?.name ?? property.key?.value) === 'signal');
      if (signal && signal.value.type !== 'Literal' && signal.value.name !== 'undefined') return;
      context.report({ node, message: 'Use fetchWithTimeout or supply a signal.' });
    }
    return {
      'Program:exit'(program) {
        const global = context.sourceCode.getScope(program);
        const references = [...global.through, ...(global.set.get('globalThis')?.references ?? [])];
        for (const { identifier } of references) {
          if (identifier.name === 'fetch') check(identifier);
          if (identifier.name !== 'globalThis' && identifier.name !== 'self') continue;
          const member = identifier.parent;
          if (member.type === 'VariableDeclarator' && member.init === identifier &&
              member.id.properties?.some(property => property.key?.name === 'fetch')) check(identifier);
          if (member.type === 'MemberExpression' && member.object === identifier &&
              (member.computed ? member.property.value : member.property.name) === 'fetch') check(member);
        }
      },
    };
  },
};

const linter = new Linter();
export function checkSource(source) {
  if (!source.includes('fetch')) return [];
  // Strip mode keeps original line numbers. Some TypeScript syntax needs lowering.
  let code;
  try {
    code = stripTypeScriptTypes(source);
  } catch (error) {
    if (error.code !== 'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX') throw error;
    code = stripTypeScriptTypes(source, { mode: 'transform' });
  }
  return linter.verify(code, {
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: false },
    plugins: { worker: { rules: { 'bounded-fetch': rule } } },
    rules: { 'worker/bounded-fetch': 'error' },
  }, { allowInlineConfig: false });
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  for (const file of globSync('cloudflare-worker/src/**/*.{js,ts}')) {
    if (file.endsWith('.d.ts')) continue;
    for (const finding of checkSource(readFileSync(file, 'utf8'))) {
      console.error(`${file}:${finding.line}: ${finding.message}`);
      process.exitCode = 1;
    }
  }
}
