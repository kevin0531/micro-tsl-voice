import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = process.cwd();
const apiDir = path.join(root, 'src', 'app', 'api');
const stashDir = path.join(root, '.gh-pages-api-stash');
const outDir = path.join(root, 'out');
const nextBin = path.join(root, 'node_modules', '.bin', 'next');

const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? '/micro-tsl-voice';

if (fs.existsSync(stashDir)) {
  console.error('Found leftover .gh-pages-api-stash directory; restoring first.');
  if (!fs.existsSync(apiDir)) {
    fs.renameSync(stashDir, apiDir);
  }
}

let stashed = false;
try {
  if (fs.existsSync(apiDir)) {
    fs.renameSync(apiDir, stashDir);
    stashed = true;
  }

  // Clear .next types cache so stale api route type references don't fail static export
  const nextTypesDir = path.join(root, '.next', 'types');
  if (fs.existsSync(nextTypesDir)) {
    fs.rmSync(nextTypesDir, { recursive: true, force: true });
  }

  const res = spawnSync(nextBin, ['build'], {
    stdio: 'inherit',
    env: {
      ...process.env,
      GITHUB_PAGES: '1',
      NEXT_PUBLIC_STATIC_EXPORT: '1',
      NEXT_PUBLIC_BASE_PATH: basePath,
    },
  });

  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }

  if (fs.existsSync(outDir)) {
    fs.writeFileSync(path.join(outDir, '.nojekyll'), '', 'utf8');
    console.log(`GitHub Pages static export ready at ${outDir} (basePath: ${basePath || '/'})`);
  }
} finally {
  if (stashed && fs.existsSync(stashDir)) {
    fs.renameSync(stashDir, apiDir);
  }
}
