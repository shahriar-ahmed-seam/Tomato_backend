import { Router } from 'express';
import { query } from '../db.js';
import { getChapterContent, prefetchAround } from '../services/pipeline_service.js';

const router = Router();

// GET /api/chapters/:novelId/list
router.get('/:novelId/list', async (req, res) => {
  try {
    const novelId = String(req.params.novelId ?? '').trim();
    if (!novelId) return res.status(400).json({ ok: false, error: 'Novel ID required' });

    const limit = Math.min(Math.max(parseInt(req.query.limit) || 50, 1), 200);
    const offset = Math.max(parseInt(req.query.offset) || 0, 0);

    const result = await query(
      `SELECT cm.id, cm.chapter_number, cm.title,
              CASE WHEN cc.chapter_id IS NOT NULL THEN true ELSE false END AS has_content
       FROM chapter_meta cm
       LEFT JOIN chapter_content cc ON cc.chapter_id = cm.id
       WHERE cm.novel_id = $1
       ORDER BY cm.chapter_number
       LIMIT $2 OFFSET $3`,
      [novelId, limit, offset]
    );

    const countRes = await query(
      'SELECT COUNT(*) as total FROM chapter_meta WHERE novel_id = $1',
      [novelId]
    );

    res.json({
      ok: true,
      chapters: result.rows.map((r) => ({
        id: r.id,
        number: r.chapter_number,
        title: r.title,
        hasContent: r.has_content,
      })),
      total: parseInt(countRes.rows[0]?.total ?? 0),
      limit,
      offset,
    });
  } catch (err) {
    console.error('[CHAPTERS] List error:', err instanceof Error ? err.message : err);
    res.status(500).json({ ok: false, error: 'Failed to list chapters' });
  }
});

// GET /api/chapters/:chapterId/content
router.get('/:chapterId/content', async (req, res) => {
  try {
    const chapterId = String(req.params.chapterId ?? '').trim();
    if (!chapterId) return res.status(400).json({ ok: false, error: 'Chapter ID required' });

    // Get chapter metadata
    const metaRes = await query(
      'SELECT id, novel_id, chapter_number, title FROM chapter_meta WHERE id = $1',
      [chapterId]
    );

    if (metaRes.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Chapter not found' });
    }

    const meta = metaRes.rows[0];

    // Get content (downloads + processes if not cached)
    const { text, cached } = await getChapterContent(chapterId);

    // Get prev/next chapter IDs for navigation
    const navRes = await query(
      `SELECT id, chapter_number, title FROM chapter_meta
       WHERE novel_id = $1 AND chapter_number IN ($2, $3)
       ORDER BY chapter_number`,
      [meta.novel_id, meta.chapter_number - 1, meta.chapter_number + 1]
    );

    const prevChapter = navRes.rows.find((r) => r.chapter_number === meta.chapter_number - 1) || null;
    const nextChapter = navRes.rows.find((r) => r.chapter_number === meta.chapter_number + 1) || null;

    // Trigger ±3 prefetch in background (don't await)
    prefetchAround(meta.novel_id, meta.chapter_number).catch((err) => {
      console.error('[PREFETCH] Error:', err instanceof Error ? err.message : err);
    });

    // Update user's reading progress
    if (req.user?.userId) {
      query(
        `INSERT INTO user_library (user_id, novel_id, status, last_chapter, updated_at)
         VALUES ($1, $2, 'reading', $3, NOW())
         ON CONFLICT (user_id, novel_id) DO UPDATE SET
           last_chapter = GREATEST(user_library.last_chapter, EXCLUDED.last_chapter),
           updated_at = NOW()`,
        [req.user.userId, meta.novel_id, meta.chapter_number]
      ).catch(() => {});
    }

    res.json({
      ok: true,
      chapter: {
        id: meta.id,
        novelId: meta.novel_id,
        number: meta.chapter_number,
        title: meta.title,
        content: text,
        cached,
      },
      navigation: {
        prev: prevChapter ? { id: prevChapter.id, number: prevChapter.chapter_number, title: prevChapter.title } : null,
        next: nextChapter ? { id: nextChapter.id, number: nextChapter.chapter_number, title: nextChapter.title } : null,
      },
    });
  } catch (err) {
    console.error('[CHAPTERS] Content error:', err instanceof Error ? err.message : err);
    res.status(500).json({ ok: false, error: 'Failed to get chapter content' });
  }
});

// POST /api/chapters/:chapterId/position — save reading position
router.post('/:chapterId/position', async (req, res) => {
  try {
    const chapterId = String(req.params.chapterId ?? '').trim();
    const position = parseInt(req.body.position ?? 0);

    const metaRes = await query(
      'SELECT novel_id, chapter_number FROM chapter_meta WHERE id = $1',
      [chapterId]
    );
    if (metaRes.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Chapter not found' });
    }

    const { novel_id, chapter_number } = metaRes.rows[0];

    await query(
      `INSERT INTO user_library (user_id, novel_id, status, last_chapter, last_position, updated_at)
       VALUES ($1, $2, 'reading', $3, $4, NOW())
       ON CONFLICT (user_id, novel_id) DO UPDATE SET
         last_chapter = $3,
         last_position = $4,
         updated_at = NOW()`,
      [req.user.userId, novel_id, chapter_number, position]
    );

    res.json({ ok: true });
  } catch (err) {
    console.error('[CHAPTERS] Position error:', err instanceof Error ? err.message : err);
    res.status(500).json({ ok: false, error: 'Failed to save position' });
  }
});

export default router;
