// Scratch paths below (S, nodePaths) point at locally downloaded models/packages; adjust before running.
// Bundle entry.mjs for the browser; tfjs comes from the repo, ort from runner/.
import {build} from '/tmp/claude-0/s/168830946496/scratchpad/runner/node_modules/esbuild/lib/main.js';
await build({entryPoints: ['entry.mjs'], bundle: true, format: 'esm', outfile: 'bench.js',
    nodePaths: ['/home/user/Nekudot/node_modules', '/tmp/claude-0/s/168830946496/scratchpad/runner/node_modules'],
    platform: 'browser', logLevel: 'warning', external: ['fs', 'path', 'worker_threads', 'perf_hooks', 'os', 'crypto']});
