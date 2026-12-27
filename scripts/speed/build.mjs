// Bundle scripts/speed/entry.mjs for the browser harness (onnxruntime-web from the repo).
import {build} from 'esbuild'; // npm i --no-save esbuild
await build({entryPoints: [new URL('entry.mjs', import.meta.url).pathname], bundle: true, format: 'esm', outfile: new URL('bench.js', import.meta.url).pathname,
    
    platform: 'browser', logLevel: 'warning', external: ['fs', 'path', 'worker_threads', 'perf_hooks', 'os', 'crypto']});
