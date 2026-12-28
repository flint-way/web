import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const frontendDir = path.resolve(__dirname, '..');
const publicDir = path.resolve(frontendDir, 'public');

fs.mkdirSync(publicDir, { recursive: true });

const wasmOut = path.join(publicDir, 'flintway.wasm');
const buildEnv = {
  ...process.env,
  GOOS: 'js',
  GOARCH: 'wasm',
};

console.log('[build-wasm] Compiling ../wasm -> public/flintway.wasm ...');
execFileSync('go', ['build', '-trimpath', '-ldflags=-s -w', '-o', wasmOut, '../wasm'], {
  cwd: frontendDir,
  env: buildEnv,
  stdio: 'inherit',
});

const goRoot = execFileSync('go', ['env', 'GOROOT'], {
  cwd: frontendDir,
  encoding: 'utf8',
}).trim();

const candidates = [
  path.join(goRoot, 'lib', 'wasm', 'wasm_exec.js'),
  path.join(goRoot, 'misc', 'wasm', 'wasm_exec.js'),
];

const wasmExecSrc = candidates.find((p) => fs.existsSync(p));
if (!wasmExecSrc) {
  throw new Error(`Could not locate wasm_exec.js in GOROOT (${goRoot})`);
}

const wasmExecDst = path.join(publicDir, 'wasm_exec.js');
fs.copyFileSync(wasmExecSrc, wasmExecDst);

const wasmSizeMB = (fs.statSync(wasmOut).size / (1024 * 1024)).toFixed(2);
console.log(`[build-wasm] Done: public/flintway.wasm (${wasmSizeMB} MB) & public/wasm_exec.js`);
