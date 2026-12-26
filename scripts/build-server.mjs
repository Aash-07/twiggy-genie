/** Bundles the server into apps/server/dist, with the migrations and dataset it needs at start. */
import { cp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'apps/server/dist');
await rm(out, { recursive: true, force: true });
await build({
  entryPoints: [path.join(root, 'apps/server/src/index.ts'), path.join(root, 'apps/server/src/setup.ts')],
  outdir: out,
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  // Argon2 is a native module, so it is installed rather than bundled. pg-native is an optional extra that is not used.
  external: ['@node-rs/argon2', 'pg-native'],
  // Some dependencies are CommonJS and call require() for Node's own modules.
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
  logLevel: 'warning',
});
await cp(path.join(root, 'packages/commerce/migrations'), path.join(out, 'migrations'), { recursive: true });
await cp(path.join(root, 'data/twiggy_genie_v1'), path.join(out, 'data'), { recursive: true });
console.log('Built apps/server/dist');
