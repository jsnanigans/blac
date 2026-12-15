import path from 'node:path';
import ts from 'typescript';

const config = ts.getParsedCommandLineOfConfigFile(
  'scripts/local-dirtytalk/tsconfig.json',
  {},
  {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (error) => {
      throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'));
    },
  },
);
if (process.env.DIRTYTALK_ROOT) {
  const root = path.resolve(process.env.DIRTYTALK_ROOT);
  config.options.rootDir = path.parse(root).root;
  for (const pkg of ['engine', 'structural']) {
    config.options.paths[`@dirtytalk/${pkg}`] = [
      path.join(root, 'packages', pkg, 'src/index.ts'),
    ];
  }
}
const host = ts.createCompilerHost(config.options);
const program = ts.createProgram(config.fileNames, config.options, host);
const diagnostics = [...config.errors, ...ts.getPreEmitDiagnostics(program)];
if (diagnostics.length) {
  console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, host));
  process.exitCode = 1;
}
