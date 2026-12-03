// Genera src/assets/audit/changelog.json con el historial de Git (autor, fecha, mensaje y archivos).
// Lo usa la Auditoria de cambios para mostrar quien modifico programas y configuracion.
// Render compila sin la carpeta .git, por eso el JSON se versiona: correr `npm run changelog` antes de cada commit.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(here, '../src/assets/audit/changelog.json');

const CONFIG = /(\.ya?ml|\.properties|\.env(\.example)?|Dockerfile|nginx\.conf|angular\.json|package\.json|pom\.xml|tailwind\.config\.js|tsconfig.*\.json|\.gitignore)$/i;

function kind(path) {
  if (CONFIG.test(path)) return 'config';
  if (/\.(md|pdf|docx?)$/i.test(path)) return 'docs';
  if (/\.sql$/i.test(path)) return 'db';
  return 'code';
}

const raw = execFileSync('git', ['log', '-n', '200', '--date=iso-strict',
  '--pretty=format:%x1e%H%x1f%an%x1f%ae%x1f%ad%x1f%s', '--name-only'], { cwd: resolve(here, '../..'), encoding: 'utf8' });

const commits = raw.split('\x1e').filter(Boolean).map(block => {
  const [header, ...files] = block.split('\n');
  const [hash, author, email, date, message] = header.split('\x1f');
  const list = files.map(f => f.trim()).filter(Boolean)
    .map(path => ({ path, kind: kind(path), module: path.includes('/') ? path.split('/')[0] : '(raíz)' }));
  return { hash: hash.slice(0, 8), author, email: email.replace(/(.).*(@.*)/, '$1***$2'), date, message, files: list };
});

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify({ generatedAt: new Date().toISOString(), commits }, null, 1));
console.log(`changelog.json: ${commits.length} commits`);
