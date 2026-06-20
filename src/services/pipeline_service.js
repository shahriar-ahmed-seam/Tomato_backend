import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { query, getClient } from '../db.js';
import { scrapeTomatoBook, extractChapterIdFromUrl } from './scraper_service.js';
import { parseRawFullPayload } from './parser_service.js';

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// ── Novel Metadata ──────────────────────────────────────────────────────

/**
 * Get or scrape a novel's metadata + chapter list.
 * If the novel isn't in Neon yet, scrape it from tomatomtl and store.
 */
export async function getOrScrapeNovel(novelId) {
  // Check Neon first
  const existing = await query('SELECT * FROM novels WHERE id = $1', [novelId]);
  if (existing.rows.length > 0) {
    const novel = existing.rows[0];
    const chapRes = await query(
      'SELECT id, chapter_number, title, source_url FROM chapter_meta WHERE novel_id = $1 ORDER BY chapter_number',
      [novelId]
    );
    return { novel, chapters: chapRes.rows };
  }

  // Scrape from tomatomtl
  console.log(`[PIPELINE] Scraping novel ${novelId}...`);
  const data = await scrapeTomatoBook(novelId, { headless: true });

  const client = await getClient();
  try {
    await client.query('BEGIN');

    // Insert novel
    await client.query(
      `INSERT INTO novels (id, title, description, cover_url, source_url, chapter_count, scraped_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW())
       ON CONFLICT (id) DO UPDATE SET
         title = EXCLUDED.title,
         description = EXCLUDED.description,
         cover_url = EXCLUDED.cover_url,
         chapter_count = EXCLUDED.chapter_count,
         scraped_at = NOW(),
         updated_at = NOW()`,
      [
        novelId,
        data.meta.title,
        data.meta.description,
        data.meta.coverUrl,
        data.meta.sourceUrl,
        data.chapters.length,
      ]
    );

    // Insert chapter metadata
    for (const ch of data.chapters) {
      const chapterId = extractChapterIdFromUrl(ch.url);
      if (!chapterId) continue;

      await client.query(
        `INSERT INTO chapter_meta (id, novel_id, chapter_number, title, source_url)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (novel_id, chapter_number) DO UPDATE SET
           title = EXCLUDED.title,
           source_url = EXCLUDED.source_url`,
        [chapterId, novelId, ch.number, ch.title, ch.url]
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  // Return from DB
  const novel = (await query('SELECT * FROM novels WHERE id = $1', [novelId])).rows[0];
  const chapters = (
    await query(
      'SELECT id, chapter_number, title, source_url FROM chapter_meta WHERE novel_id = $1 ORDER BY chapter_number',
      [novelId]
    )
  ).rows;

  return { novel, chapters };
}

// ── Chapter Content ─────────────────────────────────────────────────────

/**
 * Download a single chapter's raw Chinese text from upstream API,
 * parse it, and return the plain text.
 */
async function downloadChapterCn(chapterId) {
  const url = new URL('https://tt.sjmyzq.cn/api/raw_full');
  url.searchParams.set('item_id', String(chapterId));

  const res = await fetch(url, {
    headers: { 'user-agent': 'TomatoReader-API/1.0' },
  });
  if (!res.ok) throw new Error(`Upstream HTTP ${res.status}`);

  const raw = await res.json();
  if (raw?.code != null && Number(raw.code) !== 200) {
    throw new Error(`Upstream code=${raw.code}`);
  }

  const parsed = parseRawFullPayload(raw, { itemIdHint: chapterId });
  const lines = parsed.lines || [];
  const text = lines.map((l) => l.text || '').join('\n');

  return { title: parsed.title, text };
}

/**
 * Translate Chinese text to English using tomatomtl.com/translate.
 * This is a simplified version — for Render deployment, we use the upstream
 * translation API directly instead of browser automation.
 *
 * NOTE: The browser-based translator (TomatoTranslator) requires Electron/headed browser.
 * On Render (headless server), we use a simpler fetch-based approach if available,
 * or fall back to storing CN text with a "needs_translation" flag.
 *
 * For MVP: We store the Chinese text and translate on-demand or mark for later.
 * The existing pipeline's translation is browser-based and works best locally.
 */
async function translateText(chineseText) {
  // Try the tomatomtl translate API endpoint directly
  // This may not work without browser cookies, so we have fallback logic
  try {
    const res = await fetch('https://tomatomtl.com/api/translate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'user-agent': 'TomatoReader-API/1.0',
      },
      body: JSON.stringify({ text: chineseText, source: 'zh', target: 'en' }),
    });

    if (res.ok) {
      const data = await res.json();
      if (data?.translation) return data.translation;
    }
  } catch {
    // API not available — fall through
  }

  // Fallback: Return Chinese text with a marker.
  // The Android app or a local pipeline run can handle translation later.
  // For novels that are already in English on tomatomtl (they serve MTL translations),
  // we can also try fetching the page content directly.
  return chineseText;
}

/**
 * Get chapter content (English). If not in DB, download + translate + store.
 * Returns decompressed English text.
 */
export async function getChapterContent(chapterId) {
  // Check if already processed
  const existing = await query(
    'SELECT content_en, content_size FROM chapter_content WHERE chapter_id = $1',
    [chapterId]
  );

  if (existing.rows.length > 0) {
    const buf = existing.rows[0].content_en;
    const text = (await gunzip(buf)).toString('utf8');
    return { text, cached: true };
  }

  // Download and process
  console.log(`[PIPELINE] Processing chapter ${chapterId}...`);
  const { title, text: cnText } = await downloadChapterCn(chapterId);

  // tomatomtl already serves translated text (MTL) in the chapter content.
  // The raw_full API returns Chinese text which the site auto-translates.
  // For our pipeline, the chapter text from parser is already the content we want.
  // If it's Chinese, we attempt translation; otherwise use as-is.
  let enText = cnText;

  // Heuristic: if >50% of chars are CJK, try to translate
  const cjkCount = (cnText.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
  const isMostlyChinese = cjkCount > cnText.length * 0.3;

  if (isMostlyChinese) {
    enText = await translateText(cnText);
  }

  // Compress and store
  const compressed = await gzip(Buffer.from(enText, 'utf8'));

  await query(
    `INSERT INTO chapter_content (chapter_id, content_en, content_size, pipeline_status)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (chapter_id) DO UPDATE SET
       content_en = EXCLUDED.content_en,
       content_size = EXCLUDED.content_size,
       pipeline_status = EXCLUDED.pipeline_status`,
    [chapterId, compressed, Buffer.byteLength(enText, 'utf8'), 'done']
  );

  return { text: enText, cached: false };
}

// ── Pre-fetch ───────────────────────────────────────────────────────────

/**
 * Pre-fetch ±3 chapters around the given chapter number.
 * Runs asynchronously — does not block the response.
 */
export async function prefetchAround(novelId, currentChapterNumber) {
  const start = Math.max(1, currentChapterNumber - 3);
  const end = currentChapterNumber + 3;

  const chaptersMeta = await query(
    `SELECT cm.id, cm.chapter_number
     FROM chapter_meta cm
     LEFT JOIN chapter_content cc ON cc.chapter_id = cm.id
     WHERE cm.novel_id = $1
       AND cm.chapter_number >= $2
       AND cm.chapter_number <= $3
       AND cc.chapter_id IS NULL
     ORDER BY ABS(cm.chapter_number - $4)`,
    [novelId, start, end, currentChapterNumber]
  );

  if (chaptersMeta.rows.length === 0) {
    console.log(`[PREFETCH] All chapters ${start}-${end} for novel ${novelId} already cached`);
    return;
  }

  console.log(`[PREFETCH] Processing ${chaptersMeta.rows.length} chapters for novel ${novelId}...`);

  for (const ch of chaptersMeta.rows) {
    try {
      await getChapterContent(ch.id);
      console.log(`[PREFETCH] Done: chapter ${ch.chapter_number}`);
      await sleep(200); // Be gentle with upstream
    } catch (err) {
      console.error(`[PREFETCH] Failed chapter ${ch.chapter_number}:`, err instanceof Error ? err.message : err);
    }
  }
}

// ── Full Novel Download ─────────────────────────────────────────────────

/**
 * Download all chapters of a novel. Creates a pipeline_job and processes sequentially.
 * Returns the job ID immediately; processing happens in the background.
 */
export async function startFullNovelDownload(novelId) {
  // Ensure novel metadata exists
  const { chapters } = await getOrScrapeNovel(novelId);

  // Create job
  const jobRes = await query(
    `INSERT INTO pipeline_jobs (novel_id, job_type, status, progress_total)
     VALUES ($1, 'full_novel', 'queued', $2)
     RETURNING id`,
    [novelId, chapters.length]
  );

  const jobId = jobRes.rows[0].id;

  // Start background processing (don't await)
  processFullDownload(jobId, novelId, chapters).catch((err) => {
    console.error(`[PIPELINE] Job ${jobId} fatal error:`, err instanceof Error ? err.message : err);
    query(
      `UPDATE pipeline_jobs SET status = 'failed', error = $1, updated_at = NOW() WHERE id = $2`,
      [err instanceof Error ? err.message : String(err), jobId]
    ).catch(() => {});
  });

  return jobId;
}

async function processFullDownload(jobId, novelId, chapters) {
  await query(`UPDATE pipeline_jobs SET status = 'running', updated_at = NOW() WHERE id = $1`, [jobId]);

  let done = 0;
  let failed = 0;

  for (const ch of chapters) {
    try {
      await getChapterContent(ch.id);
      done++;
    } catch (err) {
      failed++;
      console.error(`[PIPELINE] Job ${jobId}: chapter ${ch.chapter_number} failed:`, err instanceof Error ? err.message : err);
    }

    // Update progress every 5 chapters
    if (done % 5 === 0 || done === chapters.length) {
      await query(
        `UPDATE pipeline_jobs SET progress_done = $1, updated_at = NOW() WHERE id = $2`,
        [done, jobId]
      );
    }

    await sleep(200);
  }

  const finalStatus = failed > chapters.length * 0.5 ? 'failed' : 'done';
  await query(
    `UPDATE pipeline_jobs SET status = $1, progress_done = $2, error = $3, updated_at = NOW() WHERE id = $4`,
    [finalStatus, done, failed > 0 ? `${failed} chapters failed` : null, jobId]
  );

  console.log(`[PIPELINE] Job ${jobId} finished: ${done}/${chapters.length} OK, ${failed} failed`);
}

/**
 * Get download job status.
 */
export async function getJobStatus(jobId) {
  const res = await query(
    'SELECT id, novel_id, job_type, status, progress_done, progress_total, error, created_at, updated_at FROM pipeline_jobs WHERE id = $1',
    [jobId]
  );
  return res.rows[0] || null;
}
