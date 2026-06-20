import { Router } from 'express';
import { query } from '../db.js';
import { startFullNovelDownload, getJobStatus } from '../services/pipeline_service.js';

const router = Router();

// POST /api/downloads/:novelId — trigger full novel download
router.post('/:novelId', async (req, res) => {
  try {
    const novelId = String(req.params.novelId ?? '').trim();
    if (!novelId) return res.status(400).json({ ok: false, error: 'Novel ID required' });

    // Check for existing running job
    const existingRes = await query(
      `SELECT id, status, progress_done, progress_total FROM pipeline_jobs
       WHERE novel_id = $1 AND job_type = 'full_novel' AND status IN ('queued', 'running')
       ORDER BY created_at DESC LIMIT 1`,
      [novelId]
    );

    if (existingRes.rows.length > 0) {
      const job = existingRes.rows[0];
      return res.json({
        ok: true,
        jobId: job.id,
        status: job.status,
        progress: { done: job.progress_done, total: job.progress_total },
        message: 'Download already in progress',
      });
    }

    const jobId = await startFullNovelDownload(novelId);

    res.status(202).json({
      ok: true,
      jobId,
      message: 'Download started',
    });
  } catch (err) {
    console.error('[DOWNLOADS] Start error:', err instanceof Error ? err.message : err);
    res.status(500).json({ ok: false, error: 'Failed to start download' });
  }
});

// GET /api/downloads/status/:jobId — check download progress
router.get('/status/:jobId', async (req, res) => {
  try {
    const jobId = String(req.params.jobId ?? '').trim();
    if (!jobId) return res.status(400).json({ ok: false, error: 'Job ID required' });

    const job = await getJobStatus(jobId);
    if (!job) return res.status(404).json({ ok: false, error: 'Job not found' });

    res.json({
      ok: true,
      job: {
        id: job.id,
        novelId: job.novel_id,
        type: job.job_type,
        status: job.status,
        progress: { done: job.progress_done, total: job.progress_total },
        error: job.error,
        createdAt: job.created_at,
        updatedAt: job.updated_at,
      },
    });
  } catch (err) {
    console.error('[DOWNLOADS] Status error:', err instanceof Error ? err.message : err);
    res.status(500).json({ ok: false, error: 'Failed to get job status' });
  }
});

// GET /api/downloads/novel/:novelId — get all jobs for a novel
router.get('/novel/:novelId', async (req, res) => {
  try {
    const novelId = String(req.params.novelId ?? '').trim();
    const result = await query(
      `SELECT id, job_type, status, progress_done, progress_total, error, created_at, updated_at
       FROM pipeline_jobs WHERE novel_id = $1 ORDER BY created_at DESC LIMIT 10`,
      [novelId]
    );

    res.json({ ok: true, jobs: result.rows });
  } catch (err) {
    console.error('[DOWNLOADS] Novel jobs error:', err instanceof Error ? err.message : err);
    res.status(500).json({ ok: false, error: 'Failed to get jobs' });
  }
});

export default router;
