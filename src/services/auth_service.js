import jwt from 'jsonwebtoken';
import bcrypt from 'bcrypt';
import crypto from 'node:crypto';
import { query } from '../db.js';

const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
const JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'dev-refresh-secret-change-me';
const ACCESS_TOKEN_EXPIRY = '15m';
const REFRESH_TOKEN_EXPIRY_DAYS = 30;
const SALT_ROUNDS = 12;

/**
 * Hash a password with bcrypt.
 */
export function hashPassword(password) {
  return bcrypt.hash(password, SALT_ROUNDS);
}

/**
 * Compare plaintext password against hash.
 */
export function verifyPassword(password, hash) {
  return bcrypt.compare(password, hash);
}

/**
 * Generate a JWT access token.
 */
export function generateAccessToken(user) {
  return jwt.sign(
    { userId: user.id, email: user.email },
    JWT_SECRET,
    { expiresIn: ACCESS_TOKEN_EXPIRY }
  );
}

/**
 * Generate a refresh token and store its hash in DB.
 */
export async function generateRefreshToken(userId) {
  const token = crypto.randomBytes(48).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_EXPIRY_DAYS * 24 * 60 * 60 * 1000);

  await query(
    'INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)',
    [userId, tokenHash, expiresAt.toISOString()]
  );

  return token;
}

/**
 * Verify an access token. Returns decoded payload or throws.
 */
export function verifyAccessToken(token) {
  return jwt.verify(token, JWT_SECRET);
}

/**
 * Verify and consume a refresh token. Returns user_id or null.
 */
export async function verifyRefreshToken(token) {
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

  const res = await query(
    'DELETE FROM refresh_tokens WHERE token_hash = $1 AND expires_at > NOW() RETURNING user_id',
    [tokenHash]
  );

  if (res.rows.length === 0) return null;
  return res.rows[0].user_id;
}

/**
 * Clean up expired refresh tokens (called periodically).
 */
export async function cleanExpiredTokens() {
  await query('DELETE FROM refresh_tokens WHERE expires_at < NOW()');
}

/**
 * Register a new user with email + password.
 */
export async function registerUser(email, password, displayName) {
  const existing = await query('SELECT id FROM users WHERE email = $1', [email]);
  if (existing.rows.length > 0) {
    throw new Error('Email already registered');
  }

  const hash = await hashPassword(password);
  const res = await query(
    `INSERT INTO users (email, password_hash, display_name) 
     VALUES ($1, $2, $3) RETURNING id, email, display_name, created_at`,
    [email, hash, displayName || email.split('@')[0]]
  );

  return res.rows[0];
}

/**
 * Login with email + password. Returns user or null.
 */
export async function loginUser(email, password) {
  const res = await query(
    'SELECT id, email, password_hash, display_name, avatar_url FROM users WHERE email = $1',
    [email]
  );

  if (res.rows.length === 0) return null;
  const user = res.rows[0];

  if (!user.password_hash) return null; // Google-only account
  const valid = await verifyPassword(password, user.password_hash);
  if (!valid) return null;

  return { id: user.id, email: user.email, display_name: user.display_name, avatar_url: user.avatar_url };
}

/**
 * Google Sign-In: verify Google ID token, create or find user.
 */
export async function googleAuth(googleIdToken, googleClientId) {
  const { OAuth2Client } = await import('google-auth-library');
  const client = new OAuth2Client(googleClientId);

  const ticket = await client.verifyIdToken({
    idToken: googleIdToken,
    audience: googleClientId,
  });

  const payload = ticket.getPayload();
  if (!payload || !payload.email) {
    throw new Error('Invalid Google token');
  }

  const { sub: googleId, email, name, picture } = payload;

  // Check if user exists by google_id
  let res = await query('SELECT id, email, display_name, avatar_url FROM users WHERE google_id = $1', [googleId]);

  if (res.rows.length > 0) {
    return res.rows[0];
  }

  // Check if user exists by email (link accounts)
  res = await query('SELECT id, email, display_name, avatar_url FROM users WHERE email = $1', [email]);

  if (res.rows.length > 0) {
    // Link Google ID to existing account
    await query('UPDATE users SET google_id = $1, avatar_url = COALESCE(avatar_url, $2) WHERE id = $3', [
      googleId, picture, res.rows[0].id
    ]);
    return res.rows[0];
  }

  // Create new user
  res = await query(
    `INSERT INTO users (email, display_name, google_id, avatar_url) 
     VALUES ($1, $2, $3, $4) RETURNING id, email, display_name, avatar_url`,
    [email, name || email.split('@')[0], googleId, picture]
  );

  return res.rows[0];
}
