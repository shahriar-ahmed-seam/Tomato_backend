import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { query } from '../src/db.js';

// Setup paths
const NOVEL_DIR = 'C:/Users/Seam/Desktop/novel_scraper/ttsjmyzq/Novels/After Returning From Cultivating Immortality, I Transmigrated Into A Book And Became The Main Villain';
const JSON_DIR = path.join(NOVEL_DIR, 'json');
const TXT_DIR = path.join(NOVEL_DIR, 'translated', 'txt');

const USER_EMAIL = 'shahriarseam17@gmail.com';
const NOVEL_ID = '7444123808539085886';

async function main() {
  console.log('--- Starting Local Novel Import ---');

  // 1. Verify user exists
  const userRes = await query('SELECT id, email, display_name FROM users WHERE email = $1', [USER_EMAIL]);
  if (userRes.rows.length === 0) {
    console.error(`Error: User with email ${USER_EMAIL} not found in database.`);
    process.exit(1);
  }
  const user = userRes.rows[0];
  console.log(`Verified User: ${user.display_name} (${user.email}) -> ID: ${user.id}`);

  // 2. Read json files
  if (!fs.existsSync(JSON_DIR)) {
    console.error(`Error: JSON directory does not exist at ${JSON_DIR}`);
    process.exit(1);
  }
  if (!fs.existsSync(TXT_DIR)) {
    console.error(`Error: TXT directory does not exist at ${TXT_DIR}`);
    process.exit(1);
  }

  const jsonFiles = fs.readdirSync(JSON_DIR)
    .filter(file => file.endsWith('.json'))
    .sort(); // Sort alphabetically so we import in order

  console.log(`Found ${jsonFiles.length} chapter files to import.`);

  // 3. Create or update novel
  const novelTitle = 'After Returning From Cultivating Immortality, I Transmigrated Into A Book And Became The Main Villain';
  const novelDescription = 'After returning from 100,000 years of cultivation in the immortal world, Qin Feng found himself reborn back on Earth as a wealthy playboy and a minor villain in a cliché urban cultivation novel. Armed with his vast immortal experience and double buffs, he sets out to change his fate...';
  const coverUrl = 'https://picsum.photos/id/1025/300/450';
  const sourceUrl = `https://fanqie.com/page/${NOVEL_ID}`;
  const genre = 'Urban / Cultivation / Transmigration / Villain';
  const status = 'completed';

  console.log(`Upserting novel ${NOVEL_ID}...`);
  await query(
    `INSERT INTO novels (id, title, description, cover_url, source_url, genre, status, chapter_count, scraped_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
     ON CONFLICT (id) DO UPDATE SET
       title = EXCLUDED.title,
       description = EXCLUDED.description,
       cover_url = EXCLUDED.cover_url,
       source_url = EXCLUDED.source_url,
       genre = EXCLUDED.genre,
       status = EXCLUDED.status,
       chapter_count = EXCLUDED.chapter_count,
       scraped_at = EXCLUDED.scraped_at`,
    [NOVEL_ID, novelTitle, novelDescription, coverUrl, sourceUrl, genre, status, jsonFiles.length]
  );

  // 4. Ensure novel is in user library
  console.log(`Adding novel to user library for user ${user.id}...`);
  await query(
    `INSERT INTO user_library (user_id, novel_id, status, last_chapter, last_position, bookmarked, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, NOW())
     ON CONFLICT (user_id, novel_id) DO UPDATE SET
       updated_at = NOW()`,
    [user.id, NOVEL_ID, 'reading', 1, 0, false]
  );

  // 5. Import chapters
  console.log('Importing chapters...');
  let importedCount = 0;

  for (const file of jsonFiles) {
    const jsonPath = path.join(JSON_DIR, file);
    const txtPath = path.join(TXT_DIR, file.replace(/\.json$/, '.txt'));

    if (!fs.existsSync(txtPath)) {
      console.warn(`Warning: Matching text file not found for ${file}. Skipping.`);
      continue;
    }

    // Read metadata
    const metaData = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    const chapterNumber = metaData.chapter.chapterNumber;
    const chapterId = metaData.itemId;

    if (!chapterId) {
      console.warn(`Warning: Missing itemId in metadata file ${file}. Skipping.`);
      continue;
    }

    // Read translated text
    const txtContent = fs.readFileSync(txtPath, 'utf8');
    const lines = txtContent.split(/\r?\n/);
    const rawTitle = lines[0].trim();
    
    // Trim empty lines at start of content
    const contentLines = lines.slice(1);
    while (contentLines.length > 0 && contentLines[0].trim() === '') {
      contentLines.shift();
    }
    const enText = contentLines.join('\n').trim();

    // Compress
    const compressed = zlib.gzipSync(Buffer.from(enText, 'utf8'));

    // Insert chapter_meta
    await query(
      `INSERT INTO chapter_meta (id, novel_id, chapter_number, title, source_url)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (novel_id, chapter_number) DO UPDATE SET
         id = EXCLUDED.id,
         title = EXCLUDED.title,
         source_url = EXCLUDED.source_url`,
      [chapterId, NOVEL_ID, chapterNumber, rawTitle, 'local_import']
    );

    // Insert chapter_content
    await query(
      `INSERT INTO chapter_content (chapter_id, content_en, content_size, pipeline_status)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (chapter_id) DO UPDATE SET
         content_en = EXCLUDED.content_en,
         content_size = EXCLUDED.content_size,
         pipeline_status = EXCLUDED.pipeline_status`,
      [chapterId, compressed, Buffer.byteLength(enText, 'utf8'), 'done']
    );

    importedCount++;
    if (importedCount % 50 === 0 || importedCount === jsonFiles.length) {
      console.log(`Progress: Imported ${importedCount}/${jsonFiles.length} chapters.`);
    }
  }

  console.log(`\nImport complete! Successfully imported ${importedCount} chapters.`);
  console.log(`The novel is now linked to user ${USER_EMAIL} and available in their library.`);
  process.exit(0);
}

main().catch(err => {
  console.error('Import process failed:', err);
  process.exit(1);
});
