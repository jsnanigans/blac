import ts from 'typescript';

export type Rule =
  | 'legacy-import'
  | 'legacy-hook'
  | 'legacy-options'
  | 'private-import'
  | 'registry-swap'
  | 'patch-merge'
  | 'partial-selector'
  | 'syntax';
export interface Finding {
  file: string;
  line: number;
  column: number;
  rule: Rule;
  message: string;
  fixable: boolean;
}

export interface Edit {
  start: number;
  end: number;
  text: string;
}

export function rewrite(source: string, edits: readonly Edit[]): string {
  let boundary = source.length;
  for (const { start, end, text } of [...edits].sort(
    (a, b) => b.start - a.start,
  )) {
    if (end > boundary) throw new Error('Overlapping source edits');
    source = source.slice(0, start) + text + source.slice(end);
    boundary = start;
  }
  return source;
}

function propertyName(node: ts.Node): string | undefined {
  return ts.isIdentifier(node) || ts.isStringLiteral(node)
    ? node.text
    : undefined;
}

function unwrap(node: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  )
    node = node.expression;
  return node;
}

function returnedArray(fn: ts.Expression) {
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return;
  const param = fn.parameters[0]?.name;
  if (param && !ts.isIdentifier(param)) return;
  let body: ts.Expression | undefined;
  if (ts.isBlock(fn.body)) {
    const [statement] = fn.body.statements;
    if (fn.body.statements.length === 1 && ts.isReturnStatement(statement))
      body = statement.expression;
  } else body = fn.body;
  if (!body) return;
  const array = unwrap(body);
  if (ts.isArrayLiteralExpression(array))
    return { values: array.elements, param: param?.text };
}

function missedFields(call: ts.CallExpression, selector: ts.Expression) {
  const declaration = call.parent;
  if (
    !ts.isVariableDeclaration(declaration) ||
    !ts.isArrayBindingPattern(declaration.name)
  )
    return [];
  const [state] = declaration.name.elements;
  if (
    !state ||
    !ts.isBindingElement(state) ||
    !ts.isObjectBindingPattern(state.name)
  )
    return [];
  const selected = returnedArray(selector);
  if (!selected) return [];
  const fields = new Set<string>();
  for (const value of selected.values) {
    const read = unwrap(value);
    if (ts.isIdentifier(read) && read.text === selected.param) return [];
    if (
      !ts.isPropertyAccessExpression(read) &&
      !ts.isElementAccessExpression(read)
    )
      return [];
    const base = unwrap(read.expression);
    if (ts.isIdentifier(base) && base.text === selected.param) {
      const field = ts.isPropertyAccessExpression(read)
        ? read.name.text
        : ts.isStringLiteral(read.argumentExpression)
          ? read.argumentExpression.text
          : undefined;
      if (!field) return [];
      fields.add(field);
    }
  }
  return state.name.elements.flatMap((binding) => {
    const key = propertyName(binding.propertyName ?? binding.name);
    return key && !binding.dotDotDotToken && !fields.has(key) ? [key] : [];
  });
}

function couldMerge(value: ts.Expression, program: ts.Program): boolean {
  const expr = unwrap(value);
  if (
    ts.isArrayLiteralExpression(expr) ||
    ts.isNewExpression(expr) ||
    ts.isLiteralExpression(expr) ||
    ts.isTemplateExpression(expr) ||
    ts.isArrowFunction(expr) ||
    ts.isFunctionExpression(expr)
  )
    return false;
  return couldMergeType(
    program.getTypeChecker().getTypeAtLocation(value),
    program,
  );
}

const atomic = new Set([
  'Error',
  'Date',
  'RegExp',
  'URL',
  'Promise',
  'Map',
  'ReadonlyMap',
  'Set',
  'ReadonlySet',
  'ArrayBuffer',
]);

function couldMergeType(type: ts.Type, program: ts.Program): boolean {
  const checker = program.getTypeChecker();
  const objectLike =
    ts.TypeFlags.Object |
    ts.TypeFlags.NonPrimitive |
    ts.TypeFlags.Any |
    ts.TypeFlags.Unknown |
    ts.TypeFlags.TypeParameter |
    ts.TypeFlags.Intersection;
  return (type.isUnion() ? type.types : [type]).some(
    (part) =>
      !!(part.flags & objectLike) &&
      !checker.isArrayType(part) &&
      !checker.isTupleType(part) &&
      !part.getCallSignatures().length &&
      !part.isClass() &&
      !(
        atomic.has(part.symbol?.name) &&
        part.symbol.declarations?.some((d) =>
          program.isSourceFileDefaultLibrary(d.getSourceFile()),
        )
      ),
  );
}

function objectFields(expr: ts.Expression, program: ts.Program) {
  const checker = program.getTypeChecker();
  const type = checker.getTypeAtLocation(expr);
  const fields = new Set<string>();
  for (const part of type.isUnion() ? type.types : [type]) {
    if (
      part.flags &
      (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter)
    )
      return ['*'];
    if (
      !(
        part.flags &
        (ts.TypeFlags.Object |
          ts.TypeFlags.Intersection |
          ts.TypeFlags.NonPrimitive)
      )
    )
      continue;
    const props = part.getProperties();
    const indexes = checker.getIndexInfosOfType(part);
    if (!props.length && !indexes.length) return ['*'];
    for (const { type: value } of indexes)
      if (couldMergeType(value, program)) fields.add('[key]');
    for (const prop of props) {
      if (
        couldMergeType(checker.getTypeOfSymbolAtLocation(prop, expr), program)
      )
        fields.add(prop.getName());
    }
  }
  return [...fields];
}

function patchFields(input: ts.Expression, program: ts.Program) {
  const value = unwrap(input);
  if (!ts.isObjectLiteralExpression(value)) return objectFields(value, program);
  return value.properties.flatMap((property) => {
    if (ts.isSpreadAssignment(property))
      return objectFields(property.expression, program);
    if (
      !ts.isPropertyAssignment(property) &&
      !ts.isShorthandPropertyAssignment(property)
    )
      return [];
    const expr = ts.isShorthandPropertyAssignment(property)
      ? property.name
      : property.initializer;
    return couldMerge(expr, program)
      ? [propertyName(property.name) ?? '[key]']
      : [];
  });
}

function enclosingClass(node: ts.Node) {
  return ts.findAncestor(node, ts.isClassLike);
}

function baseType(declaration: ts.ClassLikeDeclaration) {
  return declaration.heritageClauses?.find(
    (c) => c.token === ts.SyntaxKind.ExtendsKeyword,
  )?.types[0];
}

function indirectPatch(node: ts.Node) {
  if (ts.isBindingElement(node))
    return propertyName(node.propertyName ?? node.name) === 'patch';
  if (ts.isElementAccessExpression(node))
    return propertyName(node.argumentExpression) === 'patch';
  if (!ts.isPropertyAccessExpression(node) || node.name.text !== 'patch')
    return false;
  return (
    node.expression.kind !== ts.SyntaxKind.ThisKeyword ||
    !!ts.findAncestor(node, (ancestor) =>
      ts.isClassLike(ancestor)
        ? 'quit'
        : ts.isFunctionExpression(ancestor) ||
          ts.isFunctionDeclaration(ancestor) ||
          ts.isObjectLiteralExpression(ancestor),
    )
  );
}

function unsafeClassUse(node: ts.Node): boolean {
  if (
    ts.isCallExpression(node) &&
    node.expression.kind === ts.SyntaxKind.SuperKeyword
  )
    return node.arguments.length > 1 || node.arguments.some(ts.isSpreadElement);
  if (
    ts.isPropertyAccessExpression(node) &&
    node.expression.kind === ts.SyntaxKind.ThisKeyword &&
    node.name.text === 'patch'
  ) {
    const call = node.parent;
    if (
      !ts.isCallExpression(call) ||
      call.expression !== node ||
      call.questionDotToken ||
      node.questionDotToken ||
      call.arguments.length !== 1 ||
      ts.isSpreadElement(call.arguments[0])
    )
      return true;
  }
  return ts.forEachChild(node, unsafeClassUse) ?? false;
}

function extraModuleReference(node: ts.Node) {
  if (ts.isExternalModuleReference(node)) return node.expression;
  if (ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
    return node.argument.literal;
  if (
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
  )
    return node.arguments[0];
}

const privateApi = /^@blac\/(core|react)\/(internal|src|dist)(\/|$)/;

function plainGetBloc(id: ts.Identifier) {
  let expr: ts.Expression = id;
  const access = id.parent;
  if (
    ts.isPropertyAccessExpression(access) &&
    access.name.text === 'getInstance' &&
    !access.questionDotToken &&
    ts.isCallExpression(access.parent) &&
    !access.parent.arguments.length &&
    !access.parent.questionDotToken
  )
    expr = access.parent;
  const get = expr.parent;
  if (
    !ts.isPropertyAccessExpression(get) ||
    get.expression !== expr ||
    get.name.text !== 'getBloc' ||
    get.questionDotToken ||
    /\/\*|\/\//.test(get.getText())
  )
    return;
  const call = get.parent;
  if (
    ts.isCallExpression(call) &&
    call.expression === get &&
    !call.questionDotToken &&
    !call.typeArguments &&
    call.arguments.length === 1 &&
    ts.isIdentifier(call.arguments[0])
  )
    return get;
}

function hookCall(id: ts.Identifier) {
  const call = id.parent;
  if (
    !ts.isCallExpression(call) ||
    call.expression !== id ||
    call.questionDotToken ||
    call.typeArguments ||
    !call.arguments.length ||
    call.arguments.length > 2 ||
    ts.isSpreadElement(call.arguments[0])
  )
    return;
  const options = call.arguments[1];
  if (!options) return call;
  if (!ts.isObjectLiteralExpression(options) || options.properties.length > 1)
    return;
  const prop = options.properties[0];
  if (
    prop &&
    (!ts.isPropertyAssignment(prop) ||
      propertyName(prop.name) !== 'dependencySelector')
  )
    return;
  return call;
}

export function analyze(
  program: ts.Program,
  file: ts.SourceFile,
): { findings: Finding[]; edits: Edit[] } {
  const findings: Finding[] = [];
  const edits: Edit[] = [];
  const add = (
    node: ts.Node | number,
    rule: Rule,
    message: string,
    fixable = false,
  ) => {
    const { line, character } = file.getLineAndCharacterOfPosition(
      typeof node === 'number' ? node : node.getStart(file),
    );
    findings.push({
      file: file.fileName,
      line: line + 1,
      column: character + 1,
      rule,
      message,
      fixable,
    });
  };
  for (const error of program.getSyntacticDiagnostics(file))
    add(
      error.start ?? 0,
      'syntax',
      ts.flattenDiagnosticMessageText(error.messageText, ' '),
    );
  if (findings.length) return { findings, edits };

  const checker = program.getTypeChecker();
  const names = new Set<string>();
  const references = new Map<ts.Symbol, ts.Identifier[]>();
  const imports = new Map<ts.Symbol, string>();
  const named = new Map<ts.ImportDeclaration, ts.NamedImports>();
  const hooks = new Set<ts.Symbol>();
  const bases = new Set<ts.Symbol>();
  let hasIndirectPatch = false;
  const calls: ts.CallExpression[] = [];
  const edit = (node: ts.Node, text: string): Edit => ({
    start: node.getStart(file),
    end: node.end,
    text,
  });
  const imported = (node: ts.Node) => {
    const symbol = checker.getSymbolAtLocation(node);
    return symbol && imports.get(symbol);
  };
  for (const statement of file.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier)
    )
      continue;
    const mod = statement.moduleSpecifier.text;
    if (privateApi.test(mod))
      add(
        statement.moduleSpecifier,
        'private-import',
        'Use the public API or the testing entry point.',
      );
    if (
      mod !== 'blac-next' &&
      mod !== '@blac/react' &&
      mod !== '@blac/core' &&
      mod !== '@blac/core/testing'
    )
      continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) {
      if (mod === 'blac-next')
        add(statement, 'legacy-import', 'Migrate this legacy import manually.');
      continue;
    }
    named.set(statement, bindings);
    for (const spec of bindings.elements) {
      const sym = checker.getSymbolAtLocation(spec.name);
      if (!sym) continue;
      const name = (spec.propertyName ?? spec.name).text;
      imports.set(sym, mod + '/' + name);
      references.set(sym, []);
      if (
        mod === '@blac/react' &&
        (name === 'useBlocNext' || name === 'useBloc')
      )
        hooks.add(sym);
    }
  }

  function visit(node: ts.Node) {
    if (ts.isClassLike(node)) {
      const base = baseType(node);
      const symbol = base && checker.getSymbolAtLocation(base.expression);
      if (symbol) bases.add(symbol);
    }
    if (!hasIndirectPatch && indirectPatch(node)) hasIndirectPatch = true;
    if (ts.isIdentifier(node)) {
      names.add(node.text);
      if (!ts.isImportSpecifier(node.parent)) {
        const symbol = ts.isShorthandPropertyAssignment(node.parent)
          ? checker.getShorthandAssignmentValueSymbol(node.parent)
          : ts.isExportSpecifier(node.parent)
            ? checker.getExportSpecifierLocalTargetSymbol(node.parent)
            : checker.getSymbolAtLocation(node);
        if (symbol) references.get(symbol)?.push(node);
      }
    }
    if (ts.isCallExpression(node)) calls.push(node);
    const mod = extraModuleReference(node);
    if (mod && ts.isStringLiteralLike(mod)) {
      if (mod.text === 'blac-next')
        add(
          mod,
          'legacy-import',
          'Replace the legacy module and check its exports.',
        );
      if (privateApi.test(mod.text))
        add(
          mod,
          'private-import',
          'Use the public API or the testing entry point.',
        );
    }
    ts.forEachChild(node, visit);
  }
  visit(file);

  const migrated = new Set<ts.Symbol>();
  for (const [statement, bindings] of named) {
    const mod = (statement.moduleSpecifier as ts.StringLiteral).text;
    if (mod === 'blac-next') {
      const draft: Edit[] = [];
      const safe =
        !statement.importClause?.name &&
        !statement.attributes &&
        !hasIndirectPatch &&
        bindings.elements.length > 0 &&
        bindings.elements.every((spec) => {
          const name = (spec.propertyName ?? spec.name).text;
          const symbol = checker.getSymbolAtLocation(spec.name);
          if (!symbol) return false;
          const refs = references.get(symbol) ?? [];
          if (name === 'Blac') {
            if (
              spec.propertyName ||
              names.has('ensure') ||
              spec.isTypeOnly ||
              statement.importClause?.isTypeOnly ||
              !refs.length
            )
              return false;
            draft.push(edit(spec.name, 'ensure'));
            for (const ref of refs) {
              const get = plainGetBloc(ref);
              if (!get) return false;
              draft.push(edit(get, 'ensure'));
            }
            return true;
          }
          if (name !== 'Cubit') return false;
          return refs.every((ref) => {
            const owner = enclosingClass(ref);
            const base = owner && baseType(owner);
            const symbol =
              owner?.name && checker.getSymbolAtLocation(owner.name);
            return (
              owner &&
              base &&
              !(symbol && bases.has(symbol)) &&
              base.expression === ref &&
              (base.typeArguments?.length ?? 0) <= 1 &&
              !unsafeClassUse(owner) &&
              !owner.members.some(
                (m) =>
                  (ts.isConstructorDeclaration(m) && m.parameters.length) ||
                  (m.name && propertyName(m.name) === 'patch'),
              )
            );
          });
        });
      if (safe) {
        const quote = statement.moduleSpecifier.getText()[0];
        edits.push(
          ...draft,
          edit(statement.moduleSpecifier, quote + '@blac/core' + quote),
        );
        for (const spec of bindings.elements) {
          const symbol = checker.getSymbolAtLocation(spec.name);
          if (symbol) migrated.add(symbol);
        }
        if (draft.length) names.add('ensure');
      }
      add(
        statement,
        'legacy-import',
        safe
          ? 'Move to @blac/core and preserve v1 patch replacement.'
          : 'Review class construction, inheritance, indirect patches, keying and registry ownership before moving to @blac/core.',
        safe,
      );
    }
    if (mod === '@blac/react') {
      for (const spec of bindings.elements) {
        if ((spec.propertyName ?? spec.name).text !== 'useBlocNext') continue;
        const symbol = checker.getSymbolAtLocation(spec.name);
        const refs = symbol && references.get(symbol);
        const safe =
          !!refs?.length &&
          refs.every(hookCall) &&
          (!!spec.propertyName || !names.has('useBloc'));
        if (safe) {
          if (symbol) migrated.add(symbol);
          edits.push(edit(spec.propertyName ?? spec.name, 'useBloc'));
          if (!spec.propertyName)
            for (const ref of refs) edits.push(edit(ref, 'useBloc'));
        }
        add(
          spec,
          'legacy-hook',
          safe
            ? 'Use useBloc.'
            : 'Review keyed args, live deps or conflicting names before renaming useBlocNext.',
          safe,
        );
      }
    }
  }

  for (const call of calls) {
    const callee = call.expression;
    const sym = ts.isIdentifier(callee) && checker.getSymbolAtLocation(callee);
    if (sym && hooks.has(sym)) {
      const options = call.arguments[1];
      if (!options || !ts.isObjectLiteralExpression(options)) continue;
      for (const option of options.properties) {
        if (!option.name) continue;
        const key = propertyName(option.name);
        if (key === 'props' || key === 'id')
          add(
            option,
            'legacy-options',
            'Move identity to args and static key. Send live values through useBlocDeps.',
          );
        if (key === 'dependencySelector') {
          const canRename =
            (migrated.has(sym) || imports.get(sym) === '@blac/react/useBloc') &&
            ts.isPropertyAssignment(option) &&
            !options.properties.some(
              (p) =>
                ts.isSpreadAssignment(p) ||
                (p.name && propertyName(p.name) === 'select'),
            );
          if (canRename) edits.push(edit(option.name, 'select'));
          add(
            option,
            'legacy-options',
            'Rename dependencySelector to select and verify the selected values.',
            canRename,
          );
        }
        if (
          (key === 'select' || key === 'dependencySelector') &&
          ts.isPropertyAssignment(option)
        ) {
          const missed = missedFields(call, option.initializer);
          if (missed.length)
            add(
              option,
              'partial-selector',
              'Check same-key updates. The selector does not select the whole field(s) ' +
                missed.join(', ') +
                '.',
            );
        }
      }
    }
    const input = call.arguments[0];
    if (
      sym &&
      imports.get(sym) === '@blac/core/setRegistry' &&
      input &&
      ts.isCallExpression(input) &&
      imported(input.expression) === '@blac/core/testing/createTestRegistry'
    )
      add(
        call,
        'registry-swap',
        'Use startTestScope or blacTestSetup so the outgoing registry is destroyed.',
      );
    if (
      !ts.isPropertyAccessExpression(callee) ||
      callee.name.text !== 'patch' ||
      call.arguments.length !== 1 ||
      ts.isSpreadElement(input)
    )
      continue;
    const owner = enclosingClass(call);
    const base = owner && baseType(owner);
    const direct = callee.expression.kind === ts.SyntaxKind.ThisKeyword && base;
    const baseSymbol = direct && checker.getSymbolAtLocation(direct.expression);
    const target = callee.expression.getText(file);
    if (
      !(
        direct &&
        ((baseSymbol && imports.has(baseSymbol)) ||
          /Cubit|Bloc|StateContainer|DataSource/.test(
            direct.expression.getText(),
          ))
      ) &&
      !/(Cubit|Bloc|State)$|^ensure\(/.test(target)
    )
      continue;
    const preserve = !!baseSymbol && migrated.has(baseSymbol);
    const fields = patchFields(input, program);
    if (!fields.length && !preserve) continue;
    if (preserve)
      edits.push({
        start: input.end,
        end: input.end,
        text: ", { merge: 'shallow' }",
      });
    add(
      call,
      'patch-merge',
      preserve
        ? 'Preserve shallow v1 patch semantics.'
        : 'Review nested values (' +
            fields.join(', ') +
            "). Use { merge: 'shallow' } for snapshots and explicit deep merge for deltas.",
      preserve,
    );
  }
  return { findings, edits };
}
