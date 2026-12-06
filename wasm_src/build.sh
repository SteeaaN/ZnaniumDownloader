#!/usr/bin/env bash
set -euo pipefail
DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
wasm_dir="$(mktemp -d)"
trap 'rm -f -- "$wasm_dir/appBatch.wasm"; rmdir -- "$wasm_dir"' EXIT

emcc "$DIR/AppBatch.c" -o "$wasm_dir/appBatch.wasm" -Oz --no-entry --use-port=zlib -sMALLOC=emmalloc -sALLOW_MEMORY_GROWTH=1 -sEXPORTED_FUNCTIONS=_compilePath,_inflateGzip,_pdfDeflateBound,_pdfDeflate,_malloc,_free
node "$DIR/embed_app_batch.js" "$wasm_dir/appBatch.wasm"
