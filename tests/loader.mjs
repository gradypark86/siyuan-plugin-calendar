import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import ts from 'typescript';
import { compileScript, parse } from 'vue/compiler-sfc';

// Load the production TS modules and Vue setup scripts in Node, substituting
// only the host SDK and Arco's browser-specific locale imports.
const src = new URL('../src/', import.meta.url).href;
const mock = new URL('./kernel.mjs', import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'siyuan' || specifier === '@/hooks/useLocale') {
      return { url: mock, shortCircuit: true };
    }
    if (specifier.startsWith('@/') || (context.parentURL?.startsWith(src) && specifier.startsWith('.'))) {
      const url = specifier.startsWith('@/') ? src + specifier.slice(2) : new URL(specifier, context.parentURL).href;
      return { url: /\.(vue|ts)$/.test(url) ? url : url + '.ts', shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!url.startsWith(src)) return next(url, context);
    let source = readFileSync(new URL(url), 'utf8');
    if (url.endsWith('.vue')) {
      const { descriptor } = parse(source, { filename: url });
      source = compileScript(descriptor, { id: 'calendar-test' }).content;
    }
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    });
    return { format: 'module', source: outputText, shortCircuit: true };
  },
});
