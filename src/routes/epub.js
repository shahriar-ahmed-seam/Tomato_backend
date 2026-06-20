import { Router } from 'express';
import { buildNovelEpub } from '../services/epub_service.js';

const router = Router();

/**
 * GET /api/epub/:novelId
 * Generate and stream an EPUB file for the given novel.
 *
 * Query params:
 *   from - start chapter number (optional)
 *   to   - end chapter number (optional)
 */
router.get('/:novelId', async (req, res) => {
  try {
    const { novelId } = req.params;
    const fromChapter = req.query.from ? parseInt(req.query.from, 10) : undefined;
    const toChapter = req.query.to ? parseInt(req.query.to, 10) : undefined;

    console.log(`[EPUB] Generating EPUB for novel ${novelId}...`);

    const { buffer, title, chapterCount } = await buildNovelEpub(novelId, {
      fromChapter,
      toChapter,
    });

    // Sanitize title for filename
    const safeTitle = title
      .replace(/[^a-zA-Z0-9\s\-_]/g, '')
      .replace(/\s+/g, '_')
      .slice(0, 100);

    const filename = `${safeTitle}.epub`;

    console.log(`[EPUB] Generated: "${title}" (${chapterCount} chapters, ${(buffer.length / 1024).toFixed(1)} KB)`);

    res.set({
      'Content-Type': 'application/epub+zip',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': buffer.length,
    });

    res.send(buffer);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[EPUB] Error:', msg);

    if (msg.includes('not found') || msg.includes('No downloaded chapters')) {
      return res.status(404).json({ ok: false, error: msg });
    }
    res.status(500).json({ ok: false, error: 'Failed to generate EPUB' });
  }
});

export default router;
