import { defineConfig } from 'vite-plus';
import base from './vite.config';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dirtytalkRoot = process.env.DIRTYTALK_ROOT
  ? path.resolve(process.env.DIRTYTALK_ROOT)
  : path.resolve(__dirname, '../dirtytalk');

if (!fs.existsSync(dirtytalkRoot)) {
  throw new Error(
    `Local Dirtytalk checkout not found at "${dirtytalkRoot}". Set DIRTYTALK_ROOT or clone dirtytalk next to blac.`,
  );
}

const structuralSrc = path.resolve(
  dirtytalkRoot,
  'packages/structural/src/index.ts',
);
const structuralTestingSrc = path.resolve(
  dirtytalkRoot,
  'packages/structural/src/testing.ts',
);
const structuralReactSrc = path.resolve(
  dirtytalkRoot,
  'packages/structural/src/react.ts',
);
const engineSrc = path.resolve(dirtytalkRoot, 'packages/engine/src/index.ts');

for (const entry of [
  structuralSrc,
  structuralTestingSrc,
  structuralReactSrc,
  engineSrc,
]) {
  if (!fs.existsSync(entry)) {
    throw new Error(`Expected local Dirtytalk source entry at "${entry}".`);
  }
}

export default defineConfig({
  resolve: {
    alias: {
      '@dirtytalk/structural/testing': structuralTestingSrc,
      '@dirtytalk/structural/react': structuralReactSrc,
      '@dirtytalk/structural': structuralSrc,
      '@dirtytalk/engine': engineSrc,
      ...base.resolve?.alias,
    },
  },
  server: {
    fs: {
      allow: [__dirname, dirtytalkRoot],
    },
  },
  test: {
    ...base.test,
    env: { BLAC_LOCAL_DIRTYTALK: '1' },
  },
});
