/**
 * D9206 (#9206): split static API-barrel imports at build time. Domain objects
 * keep their actual bindings and synchronous methods; all transport imports
 * share one core module. Namespace and unrestricted dynamic imports retain the compatibility
 * barrel, and Node/dev consumers keep the existing source contract.
 */
import { readFileSync } from 'node:fs';
import { listModules } from '../scripts/lib/apiModules.mjs';
import { dirname, extname, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { parseSync } from 'rolldown/utils';

export function apiEntryPlugin(root) {
  const normalize = file => file.replaceAll('\\', '/');
  const src = normalize(resolve(root, 'frontend/src'));
  const api = normalize(resolve(src, 'lib/api.js'));
  const domains = normalize(resolve(src, 'lib/api'));
  const core = '\0studioos-api-core';
  const pickPrefix = '\0studioos-api-pick:';
  const picks = new Map();
  let original;
  let coreSource;
  let coreNames;
  let names;
  const parsed = (file, code) => {
    const result = parseSync(file, code);
    if (result.errors.length) throw new Error(`API import parsing failed: ${file}: ${result.errors[0].message}`);
    return result.program.body;
  };
  const nameOf = node => node.name ?? node.value;
  const bindingsOf = node => {
    if (node.type === 'Identifier') return [node.name];
    if (node.type === 'ObjectPattern') return node.properties.flatMap(p => bindingsOf(p.type === 'RestElement' ? p.argument : p.value));
    if (node.type === 'ArrayPattern') return node.elements.filter(Boolean).flatMap(bindingsOf);
    if (node.type === 'AssignmentPattern') return bindingsOf(node.left);
    if (node.type === 'RestElement') return bindingsOf(node.argument);
    throw new Error('Unsupported API binding pattern');
  };
  const exportsOf = (file, code) => {
    const result = [];
    for (const node of parsed(file, code)) {
      if (node.type !== 'ExportNamedDeclaration' || node.exportKind === 'type') continue;
      if (node.declaration) {
        const declarations = node.declaration.type === 'VariableDeclaration'
          ? node.declaration.declarations : [node.declaration];
        for (const declaration of declarations) {
          for (const name of bindingsOf(declaration.id)) result.push({ name, file, canonical: `${file}:${name}`, declared: true });
        }
      } else {
        for (const spec of node.specifiers) {
          const name = nameOf(spec.exported);
          const specifier = node.source?.value;
          const origin = specifier?.startsWith('.')
            ? normalize(resolve(dirname(file), extname(specifier) ? specifier : `${specifier}.js`)) : (specifier ?? file);
          result.push({ name, file, canonical: `${origin}:${nameOf(spec.local)}`, declared: false });
        }
      }
    }
    return result;
  };
  function prepare() {
    picks.clear();
    original = readFileSync(api, 'utf8');
    const barrel = parsed(api, original).filter(node => node.type === 'ExportAllDeclaration'
      && node.source.value === './apiModules.generated.js');
    if (barrel.length !== 1) throw new Error('The API compatibility barrel must have one generated re-export');
    const [{ start, end }] = barrel;
    coreSource = original.slice(0, start) + original.slice(start, end).replace(/[^\n]/g, ' ') + original.slice(end);
    coreNames = new Set(exportsOf(api, original).map(entry => entry.name));
    names = new Map();
    for (const name of listModules(domains)) {
      const path = normalize(resolve(domains, `${name}.js`));
      for (const entry of exportsOf(path, readFileSync(path, 'utf8'))) {
        const previous = names.get(entry.name);
        if (previous && previous.canonical !== entry.canonical) throw new Error(`Ambiguous API export: ${entry.name}`);
        if (!previous || entry.declared) names.set(entry.name, entry);
      }
    }
  }
  const isApi = (specifier, importer) => {
    if (!specifier.startsWith('.')) return false;
    const path = normalize(resolve(dirname(importer), specifier));
    return path === api || `${path}.js` === api;
  };
  return {
    name: 'studioos-api-entry',
    apply: 'build',
    enforce: 'pre',
    buildStart: prepare,
    resolveId(source, importer) {
      if (source === core || picks.has(source)) return source;
      if (importer === core && source.startsWith('.')) return this.resolve(source, api, { skipSelf: true });
    },
    load(id) {
      if (id === core) return coreSource;
      if (picks.has(id)) return picks.get(id).map(name => `export { ${JSON.stringify(name)} } from ${JSON.stringify(coreNames.has(name) ? core : names.get(name).file)};`).join('\n');
      if (id === api) return `export * from ${JSON.stringify(core)};\nexport { ${[...coreNames].map(name => JSON.stringify(name)).join(', ')} } from ${JSON.stringify(core)};\nexport * from './apiModules.generated.js';\n`;
    },
    transform(code, id) {
      if (!id.startsWith(`${src}/`) || !/\.[cm]?[jt]sx?$/.test(id) || !code.includes('api')) return;
      const edits = [];
      const statements = parsed(id, code);
      for (const node of statements) {
        const importing = node.type === 'ImportDeclaration';
        if ((!importing && node.type !== 'ExportNamedDeclaration') || !node.source || !isApi(node.source.value, id)) continue;
        if (!node.specifiers.length || node.specifiers.some(spec => spec.type !== (importing ? 'ImportSpecifier' : 'ExportSpecifier') || spec.importKind === 'type')) continue;
        const groups = new Map();
        for (const spec of node.specifiers) {
          const name = nameOf(importing ? spec.imported : spec.local);
          const target = coreNames.has(name) ? core : (names.get(name)?.file ?? api);
          const local = nameOf(importing ? spec.local : spec.exported);
          const identifier = /^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name);
          // A parsed local import binding is an identifier, including Unicode.
          const alias = importing ? local : (/^[A-Za-z_$][\w$]*$/.test(local) ? local : JSON.stringify(local));
          const binding = `${identifier} as ${alias}`;
          groups.set(target, [...(groups.get(target) ?? []), binding]);
        }
        // Keep non-import source lines stable; executable expressions are untouched.
        const replacement = [...groups].map(([target, bindings]) => `${importing ? 'import' : 'export'} { ${bindings.join(', ')} } from ${JSON.stringify(target)};`).join('');
        const padding = '\n'.repeat((code.slice(node.start, node.end).match(/\n/g) ?? []).length);
        edits.push({ start: node.start, end: node.end, text: replacement + padding });
      }
      // A destructuring .then callback names exactly the exports it can read.
      // Keep full namespaces (including rest/unknown names) compatible.
      const visit = node => {
        if (!node || typeof node !== 'object') return;
        if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression'
          && !node.callee.computed && node.callee.property.name === 'then'
          && node.callee.object.type === 'ImportExpression') {
          const imported = node.callee.object;
          const callback = node.arguments[0];
          const pattern = callback?.type === 'ArrowFunctionExpression' && callback.params.length === 1 ? callback.params[0] : null;
          if (!imported.options && typeof imported.source.value === 'string' && isApi(imported.source.value, id)
            && pattern?.type === 'ObjectPattern' && pattern.properties.length
            && pattern.properties.every(p => p.type === 'Property' && !p.computed)) {
            const selected = [...new Set(pattern.properties.map(p => nameOf(p.key)))].sort();
            if (selected.every(name => coreNames.has(name) || names.has(name))) {
              const pick = pickPrefix + createHash('sha256').update(JSON.stringify(selected)).digest('hex').slice(0, 16);
              picks.set(pick, selected);
              const padding = '\n'.repeat((code.slice(imported.start, imported.end).match(/\n/g) ?? []).length);
              edits.push({ start: imported.start, end: imported.end, text: `import(${JSON.stringify(pick)})` + padding });
            }
          }
        }
        for (const value of Object.values(node)) {
          if (Array.isArray(value)) value.forEach(visit);
          else if (value && typeof value === 'object') visit(value);
        }
      };
      statements.forEach(visit);
      if (!edits.length) return;
      let result = code;
      for (const edit of edits.sort((a, b) => b.start - a.start)) result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
      return { code: result, map: null };
    },
  };
}
