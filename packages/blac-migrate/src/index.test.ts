import { describe, expect, it } from 'vite-plus/test';
import ts from 'typescript';
import { analyze, rewrite } from './index.js';

function check(source: string) {
  const options = {
    noLib: true,
    noResolve: true,
    types: [],
    jsx: ts.JsxEmit.Preserve,
  };
  const host = ts.createCompilerHost(options);
  const file = ts.createSourceFile(
    'input.tsx',
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  host.getSourceFile = (path) => (path === 'input.tsx' ? file : undefined);
  const { findings, edits } = analyze(
    ts.createProgram(['input.tsx'], options, host),
    file,
  );
  return { output: rewrite(source, edits), findings, edits };
}

describe('migration', () => {
  it('updates direct imports, old lookups, selectors and v1 shallow patch calls once', () => {
    const result = check(`import { Blac, Cubit as Base } from "blac-next";
import { useBlocNext } from "@blac/react";
class User extends Base<State> {
  save() { this.patch({ filters: {} },); }
}
const a = Blac.getInstance().getBloc(User);
const b = Blac.getBloc(User);
const [{name}] = useBlocNext(User, {dependencySelector: s => [s.name]});`);
    expect(result.output).toContain(
      'import { ensure, Cubit as Base } from "@blac/core";',
    );
    expect(result.output).toContain(
      "this.patch({ filters: {} }, { merge: 'shallow' },)",
    );
    expect(result.output.match(/ensure\(User\)/g)).toHaveLength(2);
    expect(result.output).toContain('useBloc(User, {select: s => [s.name]})');
    expect(check(result.output).edits).toHaveLength(0);
  });

  it('preserves aliases, comments, strings and shadowed identifiers', () => {
    const result = check(`import { useBlocNext as hook } from '@blac/react';
const label = 'useBlocNext'; // useBlocNext
const a = hook(User);
function f(hook) { return hook(User, { id: 1 }); }`);
    expect(result.output).toContain(
      "import { useBloc as hook } from '@blac/react'",
    );
    expect(result.output).toContain("'useBlocNext'; // useBlocNext");
    expect(result.findings.map((f) => f.rule)).toEqual(['legacy-hook']);
  });

  it.each([
    "import {Cubit} from 'blac-next'; class B extends Cubit<S>{ go(){this['patch']({user:{}})} }",
    "import {Cubit} from 'blac-next'; class B extends Cubit<S>{ go(){super.patch({user:{}})} }",
    "import {Cubit} from 'blac-next'; class B extends Cubit<S>{ go(){const {patch} = this; patch({user:{}})} }",
    "import {Cubit} from 'blac-next'; class B extends Cubit<S>{ run = { go: () => this.patch({user:{}}) } }",
    "import {Cubit} from 'blac-next'; class B extends Cubit<S>{} class Child extends B {go(){this.patch({user:{}})}}",
    "import {Cubit} from 'blac-next'; class B extends Cubit<S>{ go(){const self = this; self.patch({user:{}})} }",
    "import {Cubit,Blac} from 'blac-next'; class B extends Cubit<S>{} Blac.getBloc(B).patch({user:{}})",
    "import {Blac} from 'blac-next'; Blac.getBloc(X, {id});",
    "import {Blac} from 'blac-next'; export {Blac};",
    "import {Blac} from 'blac-next'; const x = {Blac};",
    "import {Blac} from 'blac-next'; function f(ensure) {return Blac.getBloc(A)}",
    "import {Cubit} from 'blac-next'; class B extends Cubit<S,P>{}",
    "import {Cubit} from 'blac-next'; class B extends Cubit<S>{ save(){this.patch({},true)} }",
    "import {Cubit} from 'blac-next'; class B extends Cubit<S>{ save(){this.patch(...values)} }",
    "import {Cubit} from 'blac-next'; class B extends Cubit<S>{ constructor(){super({},options)} }",
    "import {Cubit} from 'blac-next'; class B extends Cubit {constructor(props){ super(props) }}",
    "import {useBlocNext} from '@blac/react'; useBlocNext(X,{props:{}});",
    "import {useBlocNext} from '@blac/react'; useBlocNext(X,{...options});",
    "import {useBlocNext} from '@blac/react'; const useBloc = 1; useBlocNext(X);",
    "import {useBlocNext} from '@blac/react'; useBlocNext(X); const x = ;",
  ])('does not guess at unsafe rewrites in %s', (source) => {
    const result = check(source);
    expect(result.output).toBe(source);
    expect(result.findings.length).toBeGreaterThan(0);
  });

  it('reports indirect private imports without executing any of them', () => {
    const { findings } =
      check(`import internal = require('@blac/core/internal');
export * from '@blac/core/internal';
const mod = require('@blac/core/src/symbols');
const next = import('@blac/react/dist/hooks');
type Alias = import('@blac/core/internal').X;`);
    expect(findings.map((f) => f.rule)).toEqual(
      Array(5).fill('private-import'),
    );
  });

  it('recognizes scalar patches even behind spread and return shapes', () => {
    const { findings } = check(`import { Cubit } from '@blac/core';
declare const data: { id: string, count?: number };
declare const view: { item: { id: string } };
class Page extends Cubit {
  go() { this.patch(data); this.patch({...data}); this.patch({...view}); }
}`);
    expect(findings.map((f) => f.rule)).toEqual(['patch-merge']);
  });

  it('flags narrowed selectors, implicit object merges, raw swaps and private APIs', () => {
    const source = `import {useBloc} from '@blac/react';
import {Cubit,setRegistry} from '@blac/core';
import {createTestRegistry} from '@blac/core/testing';
import {hidden} from '@blac/core/internal';
setRegistry(createTestRegistry());
class Cart extends Cubit {
  reset(){this.patch({filters:{}}); this.patch({filters:{}},{merge:'shallow'}); this.patch({active:false});}
}
const [{item: row}] = useBloc(Cart,{select:s=>[s.item?.id]});
const [{item}] = useBloc(Cart,{select:s=>[s.item]});`;
    const result = check(source);
    expect(result.findings.map((f) => f.rule)).toEqual([
      'private-import',
      'registry-swap',
      'patch-merge',
      'partial-selector',
    ]);
    expect(result.output).toBe(source);
  });
});
