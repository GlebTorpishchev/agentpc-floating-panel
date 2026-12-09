'use strict';
const path = require('node:path');
require('esbuild').buildSync({
  entryPoints: [path.join(__dirname, '../src/worker.js')],
  outfile: path.join(__dirname, '../dist/worker.cjs'),
  bundle: true, platform: 'node', target: 'node22', format: 'cjs',
  minify: true, legalComments: 'eof',
});
console.log('Worker bundled.');
