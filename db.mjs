import Database from 'better-sqlite3';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { createStore } from './lib/store.mjs';
export { DEFAULT_CLASS_ID } from './lib/store.mjs';
import path from 'node:path';

function extractFirstJsonValue(raw) {
  const text = String(raw || '');
  const start = text.search(/[[{]/);
  if (start === -1) return '';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const char = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{' || char === '[') depth += 1;
    else if (char === '}' || char === ']') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return '';
}

function parseLegacyJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    const prefix = extractFirstJsonValue(raw);
    return prefix ? JSON.parse(prefix) : null;
  }
}

function loadLegacyJson(dataDir) {
  for (const file of [path.join(dataDir, 'homework.json'), path.join(dataDir, 'homework.json.bak')]) {
    if (!existsSync(file)) continue;
    try {
      const parsed = parseLegacyJson(readFileSync(file, 'utf8') || '{}');
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

export function openStore(dataDir, defaultSubjects) {
  mkdirSync(dataDir, { recursive: true });
  const db = new Database(path.join(dataDir, 'homework.db'));
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  return createStore(db, defaultSubjects, { legacy: () => loadLegacyJson(dataDir) });
}
