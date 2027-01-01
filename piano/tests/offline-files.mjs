// The list in sw.js: every file the page is made of, with the hash of what it holds.
//
//   node tests/offline-files.mjs      writes it anew. Needed after any change to a file of the page (offline.test.mjs says so)

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LIST = /( *\/\/ the files\n)[^]*?( *\/\/ the end of the files\n)/;
// The worker itself is the browser's to keep, and the picture of a shared link is never shown by the page.
const LEFT_OUT = ['sw.js', 'share.png'];

/**
 * @param {string} folder  the folder of the page
 * @returns {string[]} the names of the files it is made of
 */
export const pageFiles = (folder) => fs.readdirSync(folder)
  .filter((name) => /\.(?:html|js|css|png|webmanifest)$/.test(name) && !LEFT_OUT.includes(name)).sort();

/**
 * @param {string} folder
 * @returns {string} sw.js as it has to be for what lies in the folder now
 */
export function workerFor(folder) {
  const lines = pageFiles(folder).map((name) => {
    const hash = createHash('sha256').update(fs.readFileSync(path.join(folder, name))).digest('base64');
    return `  '${name}': 'sha256-${hash}',\n`;
  });
  const source = fs.readFileSync(path.join(folder, 'sw.js'), 'utf8');
  if (!LIST.test(source)) throw new Error('sw.js has no place for the list');
  return source.replace(LIST, (all, first, last) => first + lines.join('') + last);
}

/** @param {string} folder */
export const writeWorker = (folder) => fs.writeFileSync(path.join(folder, 'sw.js'), workerFor(folder));

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeWorker(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
}
