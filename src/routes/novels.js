import { Router } from 'express';
import { query } from '../db.js';
import { getOrScrapeNovel } from '../services/pipeline_service.js';

const router = Router();

// GET /api/novels/search?q=keyword
router.get('/search', async (req, res) => {
  try {
    const q = String(req.query.q ?? '').trim();
    if (!q) {
      return res.status(400).json({ ok: false, error: 'Search query required (q parameter)' });
    }

    const limit = Math.min(Math.max(parseInt(req.query.limit) || 20, 1), 50);
    const offset = Math.max(parseInt(req.query.offset) || 0, 0);

    const result = await query(
      `SELECT id, title, description, cover_url, genre, status, chapter_count,
              ts_rank(to_tsvector('english', title || ' ' || COALESCE(description, '')), plainto_tsquery('english', $1)) AS rank
       FROM novels
       WHERE to_tsvector('english', title || ' ' || COALESCE(description, '')) @@ plainto_tsquery('english', $1)
       ORDER BY rank DESC
       LIMIT $2 OFFSET $3`,
      [q, limit, offset]
    );

    res.json({ ok: true, novels: result.rows, total: result.rowCount });
  } catch (err) {
    console.error('[NOVELS] Search error:', err instanceof Error ? err.message : err);
    res.status(500).json({ ok: false, error: 'Search failed' });
  }
});

// GET /api/novels/browse?genre=&status=&sort=&limit=&offset=
router.get('/browse', async (req, res) => {
  try {
    const genre = String(req.query.genre ?? '').trim() || null;
    const status = String(req.query.status ?? '').trim() || null;
    const sort = String(req.query.sort ?? 'latest').trim();
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 20, 1), 50);
    const offset = Math.max(parseInt(req.query.offset) || 0, 0);

    const conditions = [];
    const params = [];
    let paramIdx = 1;

    if (genre) {
      conditions.push(`genre = $${paramIdx++}`);
      params.push(genre);
    }
    if (status) {
      conditions.push(`status = $${paramIdx++}`);
      params.push(status);
    }

    const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';

    const orderBy = {
      latest: 'created_at DESC',
      popular: 'chapter_count DESC',
      title: 'title ASC',
    }[sort] || 'created_at DESC';

    params.push(limit, offset);

    const result = await query(
      `SELECT id, title, description, cover_url, genre, status, chapter_count, created_at
       FROM novels
       ${where}
       ORDER BY ${orderBy}
       LIMIT $${paramIdx++} OFFSET $${paramIdx++}`,
      params
    );

    const countRes = await query(`SELECT COUNT(*) as total FROM novels ${where}`, params.slice(0, -2));

    res.json({
      ok: true,
      novels: result.rows,
      total: parseInt(countRes.rows[0]?.total ?? 0),
      limit,
      offset,
    });
  } catch (err) {
    console.error('[NOVELS] Browse error:', err instanceof Error ? err.message : err);
    res.status(500).json({ ok: false, error: 'Browse failed' });
  }
});

// GET /api/novels/:novelId
router.get('/:novelId', async (req, res) => {
  try {
    const novelId = String(req.params.novelId ?? '').trim();
    if (!novelId) {
      return res.status(400).json({ ok: false, error: 'Novel ID required' });
    }

    const { novel, chapters } = await getOrScrapeNovel(novelId);

    // Get user's library entry if exists
    let libraryEntry = null;
    if (req.user?.userId) {
      const libRes = await query(
        'SELECT status, last_chapter, last_position, bookmarked FROM user_library WHERE user_id = $1 AND novel_id = $2',
        [req.user.userId, novelId]
      );
      libraryEntry = libRes.rows[0] || null;
    }

    // Get count of chapters that have content already
    const contentCountRes = await query(
      `SELECT COUNT(*) as count FROM chapter_content cc
       INNER JOIN chapter_meta cm ON cm.id = cc.chapter_id
       WHERE cm.novel_id = $1`,
      [novelId]
    );

    res.json({
      ok: true,
      novel: {
        ...novel,
        chaptersDownloaded: parseInt(contentCountRes.rows[0]?.count ?? 0),
      },
      chapters: chapters.map((c) => ({
        id: c.id,
        number: c.chapter_number,
        title: c.title,
      })),
      library: libraryEntry,
    });
  } catch (err) {
    console.error('[NOVELS] Get novel error:', err instanceof Error ? err.message : err);
    res.status(500).json({ ok: false, error: 'Failed to get novel' });
  }
});

export default router;
