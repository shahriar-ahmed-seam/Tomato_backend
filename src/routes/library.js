import { Router } from 'express';
import { query } from '../db.js';

const router = Router();

// GET /api/library — get user's library
router.get('/', async (req, res) => {
  try {
    const status = String(req.query.status ?? '').trim() || null;
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 20, 1), 50);
    const offset = Math.max(parseInt(req.query.offset) || 0, 0);

    const conditions = ['ul.user_id = $1'];
    const params = [req.user.userId];
    let paramIdx = 2;

    if (status) {
      conditions.push(`ul.status = $${paramIdx++}`);
      params.push(status);
    }

    const where = conditions.join(' AND ');
    params.push(limit, offset);

    const result = await query(
      `SELECT ul.novel_id, ul.status, ul.last_chapter, ul.last_position, ul.bookmarked, ul.updated_at,
              n.title, n.cover_url, n.chapter_count, n.genre
       FROM user_library ul
       INNER JOIN novels n ON n.id = ul.novel_id
       WHERE ${where}
       ORDER BY ul.updated_at DESC
       LIMIT $${paramIdx++} OFFSET $${paramIdx++}`,
      params
    );

    res.json({
      ok: true,
      library: result.rows.map((r) => ({
        novelId: r.novel_id,
        title: r.title,
        coverUrl: r.cover_url,
        chapterCount: r.chapter_count,
        genre: r.genre,
        status: r.status,
        lastChapter: r.last_chapter,
        lastPosition: r.last_position,
        bookmarked: r.bookmarked,
        updatedAt: r.updated_at,
      })),
    });
  } catch (err) {
    console.error('[LIBRARY] Get error:', err instanceof Error ? err.message : err);
    res.status(500).json({ ok: false, error: 'Failed to get library' });
  }
});

// POST /api/library — update library entry
router.post('/', async (req, res) => {
  try {
    const { novelId, status, lastChapter, lastPosition, bookmarked } = req.body;

    if (!novelId) return res.status(400).json({ ok: false, error: 'novelId required' });

    const validStatuses = ['reading', 'finished', 'read_later'];
    if (status && !validStatuses.includes(status)) {
      return res.status(400).json({ ok: false, error: `Invalid status. Must be: ${validStatuses.join(', ')}` });
    }

    await query(
      `INSERT INTO user_library (user_id, novel_id, status, last_chapter, last_position, bookmarked, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW())
       ON CONFLICT (user_id, novel_id) DO UPDATE SET
         status = COALESCE($3, user_library.status),
         last_chapter = COALESCE($4, user_library.last_chapter),
         last_position = COALESCE($5, user_library.last_position),
         bookmarked = COALESCE($6, user_library.bookmarked),
         updated_at = NOW()`,
      [
        req.user.userId,
        novelId,
        status || 'reading',
        lastChapter ?? 0,
        lastPosition ?? 0,
        bookmarked ?? false,
      ]
    );

    res.json({ ok: true });
  } catch (err) {
    console.error('[LIBRARY] Update error:', err instanceof Error ? err.message : err);
    res.status(500).json({ ok: false, error: 'Failed to update library' });
  }
});

// DELETE /api/library/:novelId — remove from library
router.delete('/:novelId', async (req, res) => {
  try {
    const novelId = String(req.params.novelId ?? '').trim();
    await query('DELETE FROM user_library WHERE user_id = $1 AND novel_id = $2', [req.user.userId, novelId]);
    res.json({ ok: true });
  } catch (err) {
    console.error('[LIBRARY] Delete error:', err instanceof Error ? err.message : err);
    res.status(500).json({ ok: false, error: 'Failed to remove from library' });
  }
});

// GET /api/library/bookmarks
router.get('/bookmarks', async (req, res) => {
  try {
    const result = await query(
      `SELECT ub.id, ub.novel_id, ub.chapter_number, ub.position, ub.note, ub.created_at,
              n.title as novel_title, cm.title as chapter_title
       FROM user_bookmarks ub
       INNER JOIN novels n ON n.id = ub.novel_id
       LEFT JOIN chapter_meta cm ON cm.novel_id = ub.novel_id AND cm.chapter_number = ub.chapter_number
       WHERE ub.user_id = $1
       ORDER BY ub.created_at DESC`,
      [req.user.userId]
    );

    res.json({ ok: true, bookmarks: result.rows });
  } catch (err) {
    console.error('[LIBRARY] Bookmarks error:', err instanceof Error ? err.message : err);
    res.status(500).json({ ok: false, error: 'Failed to get bookmarks' });
  }
});

// POST /api/library/bookmarks
router.post('/bookmarks', async (req, res) => {
  try {
    const { novelId, chapterNumber, position, note } = req.body;
    if (!novelId || chapterNumber == null) {
      return res.status(400).json({ ok: false, error: 'novelId and chapterNumber required' });
    }

    const result = await query(
      `INSERT INTO user_bookmarks (user_id, novel_id, chapter_number, position, note)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [req.user.userId, novelId, chapterNumber, position ?? 0, note ?? '']
    );

    res.status(201).json({ ok: true, bookmarkId: result.rows[0].id });
  } catch (err) {
    console.error('[LIBRARY] Add bookmark error:', err instanceof Error ? err.message : err);
    res.status(500).json({ ok: false, error: 'Failed to add bookmark' });
  }
});

// DELETE /api/library/bookmarks/:bookmarkId
router.delete('/bookmarks/:bookmarkId', async (req, res) => {
  try {
    await query('DELETE FROM user_bookmarks WHERE id = $1 AND user_id = $2', [
      req.params.bookmarkId,
      req.user.userId,
    ]);
    res.json({ ok: true });
  } catch (err) {
    console.error('[LIBRARY] Delete bookmark error:', err instanceof Error ? err.message : err);
    res.status(500).json({ ok: false, error: 'Failed to delete bookmark' });
  }
});

export default router;
