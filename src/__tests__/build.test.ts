// @vitest-environment node
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

it('reuses unchanged React transforms and bundles edits on the next production build', async () => {
  await mkdir('.scratch', { recursive: true });
  const root = await mkdtemp('.scratch/build-test-');
  try {
    // Run the real config with its own cache and dist, even during npm run verify.
    for (const name of ['package.json', 'package-lock.json', 'vite.config.ts', 'react-compiler.ts', 'app-metadata.ts']) {
      await copyFile(name, join(root, name));
    }
    await writeFile(join(root, 'index.html'), '<script type="module" src="/main.tsx"></script>');
    await writeFile(join(root, 'new-tab.html'), '<title>Test</title>');
    await writeFile(join(root, 'main.tsx'), 'import { Label } from "./Label"; console.log(<Label />);');
    const edit = (label: string) => writeFile(join(root, 'Label.tsx'),
      `export function Label() { return <span>${label}</span>; }`);

    const build = async () => {
      await promisify(execFile)(process.execPath, [resolve('node_modules/vite/bin/vite.js'), 'build'], {
        cwd: root, timeout: 10000,
      });
      const cache = join(root, 'node_modules/.tmp/keeper-react/build');
      const entries = new Map<string, number>();
      for (const file of await readdir(cache)) {
        entries.set(file, (await stat(join(cache, file))).mtimeMs);
      }
      return entries;
    };

    await edit('BeforeEdit');
    const cold = await build();
    expect(cold.size).toBeGreaterThanOrEqual(2);
    expect(await build()).toEqual(cold);
    await edit('AfterEdit');
    const updated = await build();
    expect([...updated].filter(([file, time]) => cold.get(file) !== time)).toHaveLength(1);

    const assets = join(root, 'dist/assets');
    const chunks = (await readdir(assets)).filter(name => name.endsWith('.js'));
    const bundle = (await Promise.all(chunks.map(name => readFile(join(assets, name), 'utf8')))).join('\n');
    expect(bundle).toContain('AfterEdit');
    expect(bundle).not.toContain('BeforeEdit');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
