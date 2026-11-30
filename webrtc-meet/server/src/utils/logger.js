import fs from 'node:fs';
import path from 'node:path';
import { env } from '../config/env.js';

const IS_PROD = env.nodeEnv === 'production';

function writeLog(level, message, meta) {
  if (IS_PROD && level === 'debug') {
    return;
  }

  const ts = new Date().toISOString();
  const suffix = meta !== undefined ? ` ${typeof meta === 'string' ? meta : JSON.stringify(meta)}` : '';
  const line = `[${ts}] [${level.toUpperCase()}] ${message}${suffix}`;

  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }

  if (env.logFile) {
    try {
      fs.mkdirSync(path.dirname(env.logFile), { recursive: true });
      fs.appendFileSync(env.logFile, `${line}\n`, 'utf8');
    } catch {
      // Avoid crashing server if log directory is read-only.
    }
  }
}

export const logger = {
  info: (msg, meta) => writeLog('info', msg, meta),
  warn: (msg, meta) => writeLog('warn', msg, meta),
  error: (msg, meta) => writeLog('error', msg, meta),
  debug: (msg, meta) => writeLog('debug', msg, meta),
};
