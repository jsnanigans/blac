#!/usr/bin/env node
import { lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import ts from 'typescript';
import { analyze, rewrite, type Finding } from './index.js';

const help = `Usage: blac-migrate [--write] [--check] [--json] [--project tsconfig.json] <file-or-dir> ...
Dry run by default. --write applies only mechanical edits. --check exits 1 on remaining findings.
Use --project for type-aware patch analysis. Source files are never executed.`;
const ignored = new Set([
  'node_modules',
  'dist',
  'build',
  'coverage',
  'generated',
  'vendor',
  'out',
]);
function collect(path: string, paths: Set<string>) {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) return;
  if (stat.isDirectory()) {
    for (const name of readdirSync(path).sort()) {
      if (!name.startsWith('.') && !ignored.has(name))
        collect(join(path, name), paths);
    }
  } else if (
    stat.isFile() &&
    /\.[cm]?[jt]sx?$/.test(path) &&
    !/\.d\.[cm]?ts$/.test(path)
  ) {
    paths.add(resolve(path));
  }
}

function options(project?: string): ts.CompilerOptions {
  const base: ts.CompilerOptions = {
    noEmit: true,
    skipLibCheck: true,
    allowJs: true,
    jsx: ts.JsxEmit.Preserve,
  };
  if (!project)
    return {
      ...base,
      types: [],
      noLib: true,
      noResolve: true,
      target: ts.ScriptTarget.Latest,
    };
  const config = ts.getParsedCommandLineOfConfigFile(
    resolve(project),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic(d) {
        throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n'));
      },
    },
  );
  const errors = config?.errors.filter((d) => d.code !== 18003);
  if (!config || errors?.length)
    throw new Error(
      errors
        ?.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))
        .join('\n') ?? 'Invalid project',
    );
  return { ...config.options, ...base };
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      write: { type: 'boolean' },
      check: { type: 'boolean' },
      json: { type: 'boolean' },
      project: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) return console.log(help);
  const files = new Set<string>();
  for (const path of positionals) collect(path, files);
  if (!files.size) throw new Error('No matching sources.\n' + help);
  const paths = [...files].sort();
  const program = ts.createProgram(paths, options(values.project));
  const findings: Finding[] = [];
  const changes = [];
  for (const path of paths) {
    const file = program.getSourceFile(path);
    if (!file) throw new Error('Could not read ' + path);
    const result = analyze(program, file);
    const name = relative(process.cwd(), path);
    for (const finding of result.findings)
      findings.push({ ...finding, file: name });
    if (result.edits.length) {
      const updated = rewrite(file.text, result.edits);
      const original = readFileSync(path, 'utf8');
      const bom = original.startsWith('\ufeff') ? '\ufeff' : '';
      if (original !== bom + file.text)
        throw new Error('File changed during scan: ' + path);
      changes.push({ path, name, original, updated: bom + updated });
    }
  }
  if (values.write) {
    if (findings.some((f) => f.rule === 'syntax'))
      throw new Error(
        'Fix syntax errors before writing. Run without --write for locations.',
      );
    for (const { path, original, updated } of changes) {
      if (
        lstatSync(path).isSymbolicLink() ||
        readFileSync(path, 'utf8') !== original
      )
        throw new Error('File changed during scan: ' + path);
      writeFileSync(path, updated);
    }
  }
  const action = values.write ? 'updated' : 'would update';
  if (values.json)
    console.log(
      JSON.stringify({
        scanned: files.size,
        action,
        changes: changes.map((c) => c.name),
        findings,
      }),
    );
  else {
    for (const f of findings)
      console.log(
        f.file +
          ':' +
          f.line +
          ':' +
          f.column +
          ' [' +
          f.rule +
          '] ' +
          f.message +
          (f.fixable ? (values.write ? ' (fixed)' : ' (fixable)') : ''),
      );
    console.log(
      'Scanned ' +
        files.size +
        ' files, ' +
        findings.length +
        ' findings, ' +
        action +
        ' ' +
        changes.length +
        ' files.',
    );
  }
  if (findings.some((f) => f.rule === 'syntax')) process.exitCode = 2;
  else if (values.check && findings.some((f) => !values.write || !f.fixable))
    process.exitCode = 1;
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}
