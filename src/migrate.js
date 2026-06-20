import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { query } from './db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export async function migrate() {
  console.log('[MIGRATE] Checking schema...');

  let currentVersion = 0;
  try {
    const res = await query('SELECT MAX(version) as v FROM schema_version');
    currentVersion = res.rows[0]?.v ?? 0;
  } catch {
    // Table doesn't exist yet — version 0
  }

  const migrationsDir = path.join(__dirname, '..', 'migrations');
  const files = (await fs.readdir(migrationsDir))
    .filter((f) => f.endsWith('.sql'))
    .sort();

  for (const file of files) {
    const match = file.match(/^(\d+)/);
    if (!match) continue;
    const version = parseInt(match[1], 10);

    if (version <= currentVersion) {
      console.log(`[MIGRATE] Skipping ${file} (already applied)`);
      continue;
    }

    const sql = await fs.readFile(path.join(migrationsDir, file), 'utf8');
    console.log(`[MIGRATE] Applying ${file}...`);
    await query(sql);
    console.log(`[MIGRATE] Applied ${file}`);
  }

  console.log('[MIGRATE] Schema up to date');
}

// Run directly
if (process.argv[1] && process.argv[1].includes('migrate')) {
  migrate()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[MIGRATE] FAILED:', err);
      process.exit(1);
    });
}
