// Copies the ONNX Runtime Web WASM runtime into public/ort so offline Whisper
// never has to fetch its runtime from a CDN. Runs automatically before `dev`
// and `build`; the generated files are ignored by git.
import { createRequire } from 'node:module';
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// onnxruntime-web's package exports block resolving package.json directly, so
// locate its dist directory through the main entry point (dist/ort.*.js).
const ortEntry = require.resolve('onnxruntime-web');
const ortDir = existsSync(join(dirname(ortEntry), 'ort-wasm-simd-threaded.asyncify.wasm'))
  ? dirname(ortEntry)
  : join(dirname(ortEntry), 'dist');
const outDir = join(root, 'public', 'ort');
const files = ['ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm'];

mkdirSync(outDir, { recursive: true });
for (const name of files) {
  const from = join(ortDir, name);
  const to = join(outDir, name);
  if (!existsSync(from)) {
    throw new Error(`onnxruntime-web is missing ${name}. Reinstall dependencies (npm ci) and try again.`);
  }
  if (existsSync(to) && statSync(to).size === statSync(from).size) continue;
  copyFileSync(from, to);
  console.log(`[copy-ort-wasm] copied ${name} (${(statSync(to).size / 1048576).toFixed(1)} MB)`);
}
