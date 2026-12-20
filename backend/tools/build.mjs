import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const output = new URL('dist/', root);
const require = createRequire(import.meta.url);

const expected = join(realpathSync(fileURLToPath(root)), 'dist');
if (existsSync(output) && realpathSync(output) !== expected) {
  throw new Error('Build output must be inside the backend directory');
}
rmSync(output, { recursive: true, force: true });
const result = spawnSync(
  process.execPath,
  [require.resolve('typescript/bin/tsc'), '-p', 'tsconfig.json'],
  {
    cwd: root,
    stdio: 'inherit',
  },
);
if (result.error) throw result.error;
if (result.status !== 0) {
  process.exitCode = result.status ?? 1;
} else {
  copyFileSync(new URL('src/swagger.json', root), new URL('src/swagger.json', output));
}
