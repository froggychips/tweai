import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// The canary loads exactly what ships to the Chrome Web Store: dist/ from tools/build.mjs.
export default function globalSetup() {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  execFileSync(process.execPath, ['tools/build.mjs', '--no-zip'], { cwd: root, stdio: 'ignore' });
}
