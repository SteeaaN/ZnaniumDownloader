@echo off
setlocal
set "wasm_tmp=%TEMP%\znanium-app-batch-%RANDOM%-%RANDOM%.wasm"
call emcc "%~dp0AppBatch.c" -o "%wasm_tmp%" -Oz --no-entry --use-port=zlib -sMALLOC=emmalloc -sALLOW_MEMORY_GROWTH=1 -sEXPORTED_FUNCTIONS=_compilePath,_inflateGzip,_pdfDeflateBound,_pdfDeflate,_malloc,_free
if not errorlevel 1 node "%~dp0embed_app_batch.js" "%wasm_tmp%"
set "result=%errorlevel%"
if exist "%wasm_tmp%" del "%wasm_tmp%"
exit /b %result%
