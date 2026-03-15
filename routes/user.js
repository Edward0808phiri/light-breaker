/**
 * User Routes - PostgreSQL
 */

const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { query, getOne } = require('../database/db');
const { authenticate } = require('../middleware/auth');

const router = express.Router();

// Configure multer for avatar uploads
const avatarsDir = path.join(__dirname, '..', 'uploads', 'avatars');
if (!fs.existsSync(avatarsDir)) {
  fs.mkdirSync(avatarsDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, avatarsDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    cb(null, `${req.user.id}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB
  fileFilter: (req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
    cb(null, allowed.includes(file.mimetype));
  },
});

// All routes require authentication
router.use(authenticate);

// PUT /api/user/profile
router.put('/profile', async (req, res) => {
  try {
    const { displayName, email } = req.body;

    const updates = [];
    const params = [];
    let paramIndex = 1;

    if (displayName !== undefined) {
      updates.push(`display_name = $${paramIndex++}`);
      params.push(displayName);
    }
    if (email !== undefined) {
      // Check if email is taken
      const existing = await getOne(
        'SELECT id FROM users WHERE email = $1 AND id != $2',
        [email, req.user.id]
      );
      if (existing) {
        return res.status(400).json({ message: 'Email already in use' });
      }
      updates.push(`email = $${paramIndex++}`);
      params.push(email);
    }

    if (updates.length === 0) {
      return res.status(400).json({ message: 'No updates provided' });
    }

    updates.push(`updated_at = NOW()`);
    params.push(req.user.id);

    await query(
      `UPDATE users SET ${updates.join(', ')} WHERE id = $${paramIndex}`,
      params
    );

    const user = await getOne(
      `SELECT id, email, display_name, avatar, status, created_at FROM users WHERE id = $1`,
      [req.user.id]
    );

    res.json({
      id: user.id,
      email: user.email,
      displayName: user.display_name,
      avatar: user.avatar,
      status: user.status,
      createdAt: user.created_at,
    });
  } catch (error) {
    console.error('Update profile error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/user/avatar
router.post('/avatar', upload.single('avatar'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: 'No file uploaded' });
    }

    const avatarUrl = `/uploads/avatars/${req.file.filename}`;

    await query(
      'UPDATE users SET avatar = $1, updated_at = NOW() WHERE id = $2',
      [avatarUrl, req.user.id]
    );

    res.json({ avatar: avatarUrl });
  } catch (error) {
    console.error('Upload avatar error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// PUT /api/user/status
router.put('/status', async (req, res) => {
  try {
    const { status } = req.body;
    const validStatuses = ['online', 'away', 'busy', 'offline'];

    if (!validStatuses.includes(status)) {
      return res.status(400).json({ message: 'Invalid status' });
    }

    await query(
      'UPDATE users SET status = $1, updated_at = NOW() WHERE id = $2',
      [status, req.user.id]
    );

    res.json({ status });
  } catch (error) {
    console.error('Update status error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// GET /api/user/settings
router.get('/settings', async (req, res) => {
  try {
    let settings = await getOne(
      'SELECT * FROM user_settings WHERE user_id = $1',
      [req.user.id]
    );

    if (!settings) {
      await query('INSERT INTO user_settings (user_id) VALUES ($1)', [req.user.id]);
      settings = await getOne(
        'SELECT * FROM user_settings WHERE user_id = $1',
        [req.user.id]
      );
    }

    res.json({
      userId: settings.user_id,
      theme: settings.theme,
      notifications: settings.notifications,
      soundEnabled: settings.sound_enabled,
      desktopNotifications: settings.desktop_notifications,
      emailNotifications: settings.email_notifications,
      compactMode: settings.compact_mode,
      fontSize: settings.font_size,
    });
  } catch (error) {
    console.error('Get settings error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// PUT /api/user/settings
router.put('/settings', async (req, res) => {
  try {
    const {
      theme,
      notifications,
      soundEnabled,
      desktopNotifications,
      emailNotifications,
      compactMode,
      fontSize,
    } = req.body;

    const updates = [];
    const params = [];
    let paramIndex = 1;

    if (theme !== undefined) {
      updates.push(`theme = $${paramIndex++}`);
      params.push(theme);
    }
    if (notifications !== undefined) {
      updates.push(`notifications = $${paramIndex++}`);
      params.push(notifications);
    }
    if (soundEnabled !== undefined) {
      updates.push(`sound_enabled = $${paramIndex++}`);
      params.push(soundEnabled);
    }
    if (desktopNotifications !== undefined) {
      updates.push(`desktop_notifications = $${paramIndex++}`);
      params.push(desktopNotifications);
    }
    if (emailNotifications !== undefined) {
      updates.push(`email_notifications = $${paramIndex++}`);
      params.push(emailNotifications);
    }
    if (compactMode !== undefined) {
      updates.push(`compact_mode = $${paramIndex++}`);
      params.push(compactMode);
    }
    if (fontSize !== undefined) {
      updates.push(`font_size = $${paramIndex++}`);
      params.push(fontSize);
    }

    if (updates.length === 0) {
      return res.status(400).json({ message: 'No updates provided' });
    }

    params.push(req.user.id);

    await query(
      `UPDATE user_settings SET ${updates.join(', ')} WHERE user_id = $${paramIndex}`,
      params
    );

    const settings = await getOne(
      'SELECT * FROM user_settings WHERE user_id = $1',
      [req.user.id]
    );

    res.json({
      userId: settings.user_id,
      theme: settings.theme,
      notifications: settings.notifications,
      soundEnabled: settings.sound_enabled,
      desktopNotifications: settings.desktop_notifications,
      emailNotifications: settings.email_notifications,
      compactMode: settings.compact_mode,
      fontSize: settings.font_size,
    });
  } catch (error) {
    console.error('Update settings error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
