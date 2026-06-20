import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { migrate } from './migrate.js';

dotenv.config();

const app = express();
const PORT = parseInt(process.env.PORT ?? '10000', 10);

// Middleware
app.use(cors());
app.use(express.json({ limit: '5mb' }));

// Health check (for UptimeRobot keep-alive)
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'tomato-reader-api', uptime: process.uptime() });
});

// --- Import routes ---
import authRoutes from './routes/auth.js';
import novelRoutes from './routes/novels.js';
import chapterRoutes from './routes/chapters.js';
import libraryRoutes from './routes/library.js';
import downloadRoutes from './routes/downloads.js';
import ttsRoutes from './routes/tts.js';
import epubRoutes from './routes/epub.js';
import { authMiddleware } from './middleware/auth.js';

// Public routes
app.use('/api/auth', authRoutes);

// Protected routes (require JWT)
app.use('/api/novels', authMiddleware, novelRoutes);
app.use('/api/chapters', authMiddleware, chapterRoutes);
app.use('/api/library', authMiddleware, libraryRoutes);
app.use('/api/downloads', authMiddleware, downloadRoutes);
app.use('/api/tts', authMiddleware, ttsRoutes);
app.use('/api/epub', authMiddleware, epubRoutes);

// 404 handler
app.use((_req, res) => {
  res.status(404).json({ ok: false, error: 'Not found' });
});

// Error handler
app.use((err, _req, res, _next) => {
  console.error('[SERVER] Unhandled error:', err);
  res.status(500).json({ ok: false, error: 'Internal server error' });
});

// Start server
async function start() {
  console.log('[SERVER] Running migrations...');
  await migrate();

  app.listen(PORT, () => {
    console.log(`[SERVER] TomatoReader API running on http://localhost:${PORT}`);
    console.log(`[SERVER] Health: http://localhost:${PORT}/api/health`);
  });
}

start().catch((err) => {
  console.error('[SERVER] Failed to start:', err);
  process.exit(1);
});
