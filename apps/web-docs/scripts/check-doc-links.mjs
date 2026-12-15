import { readdirSync, readFileSync } from 'node:fs';
import { parse } from 'parse5';

const origin = 'https://blac.42.dog';
const pages = new Map();
const links = [];

for (const file of readdirSync('dist/docs', { recursive: true })) {
  if (!file.endsWith('index.html')) continue;
  const path = '/docs/' + file.slice(0, -'index.html'.length);
  const ids = new Set();
  pages.set(path, ids);

  function visit(node) {
    for (const { name, value } of node.attrs ?? []) {
      if (name === 'id') ids.add(value);
      if (node.tagName === 'a' && name === 'href') links.push([path, value]);
    }
    node.childNodes?.forEach(visit);
  }
  visit(parse(readFileSync('dist/docs/' + file, 'utf8')));
}

const broken = new Set();
for (const [source, href] of links) {
  const url = new URL(href, origin + source);
  const path = url.pathname.replace(/\/?$/, '/');
  if (url.origin !== origin || !path.startsWith('/docs/')) continue;
  const ids = pages.get(path);
  if (!ids || (url.hash && !ids.has(decodeURIComponent(url.hash.slice(1))))) {
    broken.add(source + ' → ' + href);
  }
}

if (!pages.has('/docs/') || broken.size) {
  console.error('Missing docs index or broken documentation links', ...broken);
  process.exitCode = 1;
} else {
  console.log('Checked documentation links on ' + pages.size + ' pages.');
}
