// Wrapper to run the comprehensive all-geometries x all-analysis-modes parity suite via Node.
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';

const script = join(dirname(fileURLToPath(import.meta.url)), 'all-geometry-modes.py');
const result = spawnSync('python3', [script, ...process.argv.slice(2)], {stdio: 'inherit'});
process.exit(result.status ?? 1);
