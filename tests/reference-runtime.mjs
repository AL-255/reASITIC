// Optional live comparisons use a separately supplied historical executable.
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';

const reference = process.env.ASITIC_REFERENCE;
export const originalBin = reference && resolve(reference, 'run/asitic.linux.2.2');
export const originalLibs = process.env.ASITIC_LIBRARY_PATH || (reference && resolve(reference, 'run/libs'));

if (originalBin) {
  const hash = createHash('sha256').update(readFileSync(originalBin)).digest('hex');
  if (hash !== '72bcb93444604b89a65cb64e5825bfcff0ac740a816120d0f171855206bd572f') {
    throw new Error(`Unexpected original ASITIC executable at ${originalBin}`);
  }
}
