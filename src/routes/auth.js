import { Router } from 'express';
import {
  registerUser,
  loginUser,
  googleAuth,
  generateAccessToken,
  generateRefreshToken,
  verifyRefreshToken,
  cleanExpiredTokens,
} from '../services/auth_service.js';
import { authMiddleware } from '../middleware/auth.js';
import { query } from '../db.js';

const router = Router();

// POST /api/auth/register
router.post('/register', async (req, res) => {
  try {
    const { email, password, displayName } = req.body;

    if (!email || !password) {
      return res.status(400).json({ ok: false, error: 'Email and password required' });
    }
    if (password.length < 6) {
      return res.status(400).json({ ok: false, error: 'Password must be at least 6 characters' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ ok: false, error: 'Invalid email format' });
    }

    const user = await registerUser(email.toLowerCase().trim(), password, displayName);
    const accessToken = generateAccessToken(user);
    const refreshToken = await generateRefreshToken(user.id);

    res.status(201).json({
      ok: true,
      user: { id: user.id, email: user.email, displayName: user.display_name },
      accessToken,
      refreshToken,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('already registered')) {
      return res.status(409).json({ ok: false, error: msg });
    }
    console.error('[AUTH] Register error:', msg);
    res.status(500).json({ ok: false, error: 'Registration failed' });
  }
});

// POST /api/auth/login
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ ok: false, error: 'Email and password required' });
    }

    const user = await loginUser(email.toLowerCase().trim(), password);
    if (!user) {
      return res.status(401).json({ ok: false, error: 'Invalid email or password' });
    }

    const accessToken = generateAccessToken(user);
    const refreshToken = await generateRefreshToken(user.id);

    res.json({
      ok: true,
      user: { id: user.id, email: user.email, displayName: user.display_name, avatarUrl: user.avatar_url },
      accessToken,
      refreshToken,
    });
  } catch (err) {
    console.error('[AUTH] Login error:', err instanceof Error ? err.message : err);
    res.status(500).json({ ok: false, error: 'Login failed' });
  }
});

// POST /api/auth/google
router.post('/google', async (req, res) => {
  try {
    const { idToken } = req.body;
    if (!idToken) {
      return res.status(400).json({ ok: false, error: 'Google ID token required' });
    }

    const googleClientId = process.env.GOOGLE_CLIENT_ID;
    if (!googleClientId) {
      return res.status(500).json({ ok: false, error: 'Google Sign-In not configured' });
    }

    const user = await googleAuth(idToken, googleClientId);
    const accessToken = generateAccessToken(user);
    const refreshToken = await generateRefreshToken(user.id);

    res.json({
      ok: true,
      user: { id: user.id, email: user.email, displayName: user.display_name, avatarUrl: user.avatar_url },
      accessToken,
      refreshToken,
    });
  } catch (err) {
    console.error('[AUTH] Google auth error:', err instanceof Error ? err.message : err);
    res.status(401).json({ ok: false, error: 'Google authentication failed' });
  }
});

// POST /api/auth/refresh
router.post('/refresh', async (req, res) => {
  try {
    const { refreshToken } = req.body;
    if (!refreshToken) {
      return res.status(400).json({ ok: false, error: 'Refresh token required' });
    }

    const userId = await verifyRefreshToken(refreshToken);
    if (!userId) {
      return res.status(401).json({ ok: false, error: 'Invalid or expired refresh token' });
    }

    const userRes = await query('SELECT id, email, display_name, avatar_url FROM users WHERE id = $1', [userId]);
    if (userRes.rows.length === 0) {
      return res.status(401).json({ ok: false, error: 'User not found' });
    }

    const user = userRes.rows[0];
    const accessToken = generateAccessToken(user);
    const newRefreshToken = await generateRefreshToken(user.id);

    res.json({ ok: true, accessToken, refreshToken: newRefreshToken });
  } catch (err) {
    console.error('[AUTH] Refresh error:', err instanceof Error ? err.message : err);
    res.status(500).json({ ok: false, error: 'Token refresh failed' });
  }
});

// GET /api/auth/me (protected)
router.get('/me', authMiddleware, async (req, res) => {
  try {
    const userRes = await query(
      'SELECT id, email, display_name, avatar_url, created_at FROM users WHERE id = $1',
      [req.user.userId]
    );
    if (userRes.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'User not found' });
    }
    const u = userRes.rows[0];
    res.json({
      ok: true,
      user: { id: u.id, email: u.email, displayName: u.display_name, avatarUrl: u.avatar_url, createdAt: u.created_at },
    });
  } catch (err) {
    console.error('[AUTH] Me error:', err instanceof Error ? err.message : err);
    res.status(500).json({ ok: false, error: 'Failed to get user info' });
  }
});

// Periodically clean expired tokens (every 6 hours)
setInterval(() => {
  cleanExpiredTokens().catch((err) => console.error('[AUTH] Token cleanup error:', err.message));
}, 6 * 60 * 60 * 1000);

export default router;
