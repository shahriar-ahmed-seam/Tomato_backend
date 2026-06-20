import { Router } from 'express';
import { query } from '../db.js';

const router = Router();

// GET /api/tts/settings — get user's TTS settings
router.get('/settings', async (req, res) => {
  try {
    const result = await query(
      `SELECT speech_rate, pitch, voice_name, pronunciation_map, skip_words
       FROM user_tts_settings WHERE user_id = $1`,
      [req.user.userId]
    );

    if (result.rows.length === 0) {
      // Return defaults
      return res.json({
        ok: true,
        settings: {
          speechRate: 1.0,
          pitch: 1.0,
          voiceName: null,
          pronunciationMap: {},
          skipWords: [],
        },
      });
    }

    const s = result.rows[0];
    res.json({
      ok: true,
      settings: {
        speechRate: s.speech_rate,
        pitch: s.pitch,
        voiceName: s.voice_name,
        pronunciationMap: s.pronunciation_map || {},
        skipWords: s.skip_words || [],
      },
    });
  } catch (err) {
    console.error('[TTS] Get settings error:', err instanceof Error ? err.message : err);
    res.status(500).json({ ok: false, error: 'Failed to get TTS settings' });
  }
});

// PUT /api/tts/settings — update TTS settings
router.put('/settings', async (req, res) => {
  try {
    const { speechRate, pitch, voiceName, pronunciationMap, skipWords } = req.body;

    await query(
      `INSERT INTO user_tts_settings (user_id, speech_rate, pitch, voice_name, pronunciation_map, skip_words, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW())
       ON CONFLICT (user_id) DO UPDATE SET
         speech_rate = COALESCE($2, user_tts_settings.speech_rate),
         pitch = COALESCE($3, user_tts_settings.pitch),
         voice_name = COALESCE($4, user_tts_settings.voice_name),
         pronunciation_map = COALESCE($5, user_tts_settings.pronunciation_map),
         skip_words = COALESCE($6, user_tts_settings.skip_words),
         updated_at = NOW()`,
      [
        req.user.userId,
        speechRate ?? null,
        pitch ?? null,
        voiceName ?? null,
        pronunciationMap ? JSON.stringify(pronunciationMap) : null,
        skipWords ? JSON.stringify(skipWords) : null,
      ]
    );

    res.json({ ok: true });
  } catch (err) {
    console.error('[TTS] Update settings error:', err instanceof Error ? err.message : err);
    res.status(500).json({ ok: false, error: 'Failed to update TTS settings' });
  }
});

export default router;
