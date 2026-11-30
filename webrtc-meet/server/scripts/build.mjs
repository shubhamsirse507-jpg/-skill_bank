import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_ROOT = path.resolve(__dirname, '..');
const SRC_DIR = path.join(SERVER_ROOT, 'src');
const DIST_DIR = path.join(SERVER_ROOT, 'dist');

fs.rmSync(DIST_DIR, { recursive: true, force: true });
fs.cpSync(SRC_DIR, DIST_DIR, { recursive: true });
console.log(`[Build] Copied webrtc-meet server sources to ${DIST_DIR}`);
