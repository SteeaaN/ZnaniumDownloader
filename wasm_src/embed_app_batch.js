const fs = require('node:fs');
const path = require('node:path');

const wasm = fs.readFileSync(process.argv[2]);
if (!WebAssembly.validate(wasm)) throw new Error('Invalid AppBatch WebAssembly module.');

const workerPath = path.join(__dirname, '..', 'worker.js');
const worker = fs.readFileSync(workerPath, 'utf8');
const declaration = /^const APP_BATCH_WASM_BASE64 = '[A-Za-z0-9+/=]*';$/m;
if (!declaration.test(worker)) throw new Error('Missing AppBatch WebAssembly declaration in worker.js.');

const embedded = worker.replace(declaration, `const APP_BATCH_WASM_BASE64 = '${wasm.toString('base64')}';`);
if (embedded !== worker) fs.writeFileSync(workerPath, embedded);
