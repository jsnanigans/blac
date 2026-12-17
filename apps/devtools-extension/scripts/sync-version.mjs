import { readFileSync, writeFileSync } from 'node:fs';

// The extension shipped 3.0.0 while devtools-ui was on 2.x, so its major stays one ahead.
const root = new URL('..', import.meta.url);
const read = (path) => JSON.parse(readFileSync(new URL(path, root), 'utf8'));
const setVersion = (path, version) => {
  const url = new URL(path, root);
  const text = readFileSync(url, 'utf8').replace(
    /("version":\s*")[^"]*"/,
    `$1${version}"`,
  );
  writeFileSync(url, text);
};

const ui = read('../../packages/devtools-ui/package.json').version;
const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(ui);
if (!match) {
  console.error(
    `devtools-ui ${ui} is not a plain x.y.z; Chrome versions cannot carry a prerelease tag.`,
  );
  process.exit(1);
}
const [major, minor, patch] = match.slice(1).map(Number);
const version = `${major + 1}.${minor}.${patch}`;

const parts = (v) => v.split('.').map(Number);
const compare = (a, b) => {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d;
  }
  return 0;
};

const manifest = read('manifest.json');
if (compare(version, manifest.version) < 0) {
  console.error(
    `Refusing to lower the extension from ${manifest.version} to ${version}.`,
  );
  process.exit(1);
}

setVersion('manifest.json', version);
setVersion('package.json', version);
console.log(`devtools-extension ${version} (devtools-ui ${ui})`);
