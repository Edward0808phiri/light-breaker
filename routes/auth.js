/**
 * Authentication Routes - PostgreSQL
 */

const express = require('express');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const { query, getOne } = require('../database/db');
const { authenticate, generateToken } = require('../middleware/auth');

const router = express.Router();

// POST /api/auth/login
router.post('/login', async (req, res) => {
  try {
    const { email, password, rememberMe } = req.body;

    if (!email || !password) {
      return res.status(400).json({ message: 'Email and password are required' });
    }

    const user = await getOne('SELECT * FROM users WHERE email = $1', [email]);

    if (!user) {
      return res.status(401).json({ message: 'Invalid email or password' });
    }

    const validPassword = bcrypt.compareSync(password, user.password);
    if (!validPassword) {
      return res.status(401).json({ message: 'Invalid email or password' });
    }

    const token = generateToken(user);

    res.json({
      token,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
        avatar: user.avatar,
        status: user.status,
      },
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/auth/register
router.post('/register', async (req, res) => {
  try {
    const { email, password, displayName } = req.body;

    if (!email || !password) {
      return res.status(400).json({ message: 'Email and password are required' });
    }

    // Check if user exists
    const existing = await getOne('SELECT id FROM users WHERE email = $1', [email]);
    if (existing) {
      return res.status(400).json({ message: 'Email already registered' });
    }

    // Hash password
    const hashedPassword = bcrypt.hashSync(password, 10);
    const userId = uuidv4();

    // Create user
    await query(
      `INSERT INTO users (id, email, password, display_name) VALUES ($1, $2, $3, $4)`,
      [userId, email, hashedPassword, displayName || email.split('@')[0]]
    );

    // Create default settings
    await query('INSERT INTO user_settings (user_id) VALUES ($1)', [userId]);

    // Create default workspace
    const workspaceId = uuidv4();
    await query(
      `INSERT INTO workspaces (id, name, description, owner_id) VALUES ($1, $2, $3, $4)`,
      [workspaceId, 'My Workspace', 'Your personal workspace', userId]
    );

    // Create default general channel
    const channelId = uuidv4();
    await query(
      `INSERT INTO channels (id, name, workspace_id, created_by) VALUES ($1, $2, $3, $4)`,
      [channelId, 'general', workspaceId, userId]
    );

    await query(
      `INSERT INTO channel_members (channel_id, user_id) VALUES ($1, $2)`,
      [channelId, userId]
    );

    res.status(201).json({
      message: 'Registration successful',
      userId,
    });
  } catch (error) {
    console.error('Register error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/auth/forgot-password
router.post('/forgot-password', async (req, res) => {
  try {
    const { email } = req.body;

    const user = await getOne('SELECT id FROM users WHERE email = $1', [email]);
    
    if (user) {
      const resetToken = uuidv4();
      const expiry = new Date(Date.now() + 3600000).toISOString(); // 1 hour

      await query(
        `UPDATE users SET reset_token = $1, reset_token_expiry = $2 WHERE id = $3`,
        [resetToken, expiry, user.id]
      );

      // In production, send email here
      console.log(`Reset token for ${email}: ${resetToken}`);
    }

    // Always return success to prevent email enumeration
    res.json({ message: 'If the email exists, a reset link has been sent' });
  } catch (error) {
    console.error('Forgot password error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/auth/reset-password
router.post('/reset-password', async (req, res) => {
  try {
    const { token, newPassword } = req.body;

    const user = await getOne(
      `SELECT id FROM users WHERE reset_token = $1 AND reset_token_expiry > NOW()`,
      [token]
    );

    if (!user) {
      return res.status(400).json({ message: 'Invalid or expired reset token' });
    }

    const hashedPassword = bcrypt.hashSync(newPassword, 10);

    await query(
      `UPDATE users SET password = $1, reset_token = NULL, reset_token_expiry = NULL WHERE id = $2`,
      [hashedPassword, user.id]
    );

    res.json({ message: 'Password reset successful' });
  } catch (error) {
    console.error('Reset password error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/auth/logout
router.post('/logout', authenticate, (req, res) => {
  res.json({ message: 'Logged out successfully' });
});

// GET /api/auth/me
router.get('/me', authenticate, async (req, res) => {
  try {
    const user = await getOne(
      `SELECT id, email, display_name, avatar, status, created_at, email_verified
       FROM users WHERE id = $1`,
      [req.user.id]
    );

    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    res.json({
      id: user.id,
      email: user.email,
      displayName: user.display_name,
      avatar: user.avatar,
      status: user.status,
      createdAt: user.created_at,
      emailVerified: user.email_verified,
    });
  } catch (error) {
    console.error('Get user error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/auth/verify-email
router.post('/verify-email', (req, res) => {
  res.json({ message: 'Email verified successfully' });
});

module.exports = router;
