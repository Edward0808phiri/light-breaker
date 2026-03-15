/**
 * Chat Routes - PostgreSQL
 */

const express = require('express');
const { v4: uuidv4 } = require('uuid');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { query, getOne, getAll } = require('../database/db');
const { authenticate } = require('../middleware/auth');

const router = express.Router();

// Configure multer for file uploads
const uploadsDir = path.join(__dirname, '..', 'uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    cb(null, `${uuidv4()}${ext}`);
  },
});

const upload = multer({ 
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
});

// All routes require authentication
router.use(authenticate);

// GET /api/chat/channels
router.get('/channels', async (req, res) => {
  try {
    // Single optimized query - gets all data including DM user info in one shot
    const channels = await getAll(`
      SELECT 
        c.id, c.name, c.workspace_id, c.type, c.created_at,
        (SELECT COUNT(*) FROM messages WHERE channel_id = c.id) as message_count,
        (SELECT content FROM messages WHERE channel_id = c.id ORDER BY created_at DESC LIMIT 1) as last_message,
        dm_user.id as dm_user_id,
        dm_user.display_name as dm_user_display_name,
        dm_user.email as dm_user_email,
        dm_user.avatar as dm_user_avatar,
        dm_user.status as dm_user_status
      FROM channels c
      INNER JOIN channel_members cm ON c.id = cm.channel_id
      LEFT JOIN LATERAL (
        SELECT u.id, u.display_name, u.email, u.avatar, u.status
        FROM channel_members cm2
        INNER JOIN users u ON cm2.user_id = u.id
        WHERE cm2.channel_id = c.id AND cm2.user_id != $1
        LIMIT 1
      ) dm_user ON c.type = 'dm'
      WHERE cm.user_id = $1
      ORDER BY c.created_at DESC
    `, [req.user.id]);

    // Map to response format
    const result = channels.map(c => ({
      id: c.id,
      name: c.type === 'dm' && c.dm_user_display_name 
        ? c.dm_user_display_name 
        : c.type === 'dm' && c.dm_user_email 
          ? c.dm_user_email 
          : c.name,
      workspaceId: c.workspace_id,
      type: c.type,
      createdAt: c.created_at,
      messageCount: parseInt(c.message_count) || 0,
      lastMessage: c.last_message,
      dmUser: c.type === 'dm' && c.dm_user_id ? {
        id: c.dm_user_id,
        displayName: c.dm_user_display_name,
        email: c.dm_user_email,
        avatar: c.dm_user_avatar,
        status: c.dm_user_status,
      } : null,
    }));

    res.json(result);
  } catch (error) {
    console.error('Get channels error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/chat/channels
router.post('/channels', async (req, res) => {
  try {
    const { name, members = [] } = req.body;
    const channelId = uuidv4();

    await query(
      `INSERT INTO channels (id, name, created_by) VALUES ($1, $2, $3)`,
      [channelId, name, req.user.id]
    );

    // Add creator as member
    await query(
      `INSERT INTO channel_members (channel_id, user_id) VALUES ($1, $2)`,
      [channelId, req.user.id]
    );

    // Add other members
    for (const memberId of members) {
      if (memberId !== req.user.id) {
        await query(
          `INSERT INTO channel_members (channel_id, user_id) VALUES ($1, $2)`,
          [channelId, memberId]
        );
      }
    }

    const channel = await getOne('SELECT * FROM channels WHERE id = $1', [channelId]);
    res.status(201).json({
      id: channel.id,
      name: channel.name,
      workspaceId: channel.workspace_id,
      type: channel.type || 'channel',
      createdAt: channel.created_at,
      messageCount: 0,
      lastMessage: null,
      dmUser: null,
    });
  } catch (error) {
    console.error('Create channel error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// GET /api/chat/channels/:channelId/messages
router.get('/channels/:channelId/messages', async (req, res) => {
  try {
    const { channelId } = req.params;
    const { limit = 50, before } = req.query;

    let sql = `
      SELECT m.*, u.display_name as user_name, u.avatar as user_avatar
      FROM messages m
      INNER JOIN users u ON m.user_id = u.id
      WHERE m.channel_id = $1 AND m.parent_id IS NULL
    `;
    const params = [channelId];

    if (before) {
      sql += ' AND m.created_at < $2';
      params.push(before);
    }

    sql += ` ORDER BY m.created_at DESC LIMIT $${params.length + 1}`;
    params.push(parseInt(limit));

    const messages = await getAll(sql, params);

    res.json(messages.map(m => ({
      id: m.id,
      channelId: m.channel_id,
      userId: m.user_id,
      userName: m.user_name,
      userAvatar: m.user_avatar,
      content: m.content,
      type: m.type,
      metadata: m.metadata || {},
      createdAt: m.created_at,
      updatedAt: m.updated_at,
    })).reverse());
  } catch (error) {
    console.error('Get messages error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/chat/channels/:channelId/messages
router.post('/channels/:channelId/messages', async (req, res) => {
  try {
    const { channelId } = req.params;
    const { content, type = 'text', metadata = {} } = req.body;
    const messageId = uuidv4();

    await query(
      `INSERT INTO messages (id, channel_id, user_id, content, type, metadata)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [messageId, channelId, req.user.id, content, type, JSON.stringify(metadata)]
    );

    const message = await getOne(`
      SELECT m.*, u.display_name as user_name, u.avatar as user_avatar
      FROM messages m
      INNER JOIN users u ON m.user_id = u.id
      WHERE m.id = $1
    `, [messageId]);

    // Broadcast via WebSocket
    const clients = req.app.get('wsClients');
    const wsMessage = JSON.stringify({
      type: 'new_message',
      channelId,
      message: {
        id: message.id,
        channelId: message.channel_id,
        userId: message.user_id,
        userName: message.user_name,
        content: message.content,
        type: message.type,
        metadata,
        createdAt: message.created_at,
      },
    });

    clients.forEach((client) => {
      if (client.readyState === 1) {
        client.send(wsMessage);
      }
    });

    res.status(201).json({
      id: message.id,
      channelId: message.channel_id,
      userId: message.user_id,
      userName: message.user_name,
      content: message.content,
      type: message.type,
      metadata,
      createdAt: message.created_at,
    });
  } catch (error) {
    console.error('Send message error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/chat/channels/:channelId/messages/:messageId/reply
router.post('/channels/:channelId/messages/:messageId/reply', async (req, res) => {
  try {
    const { channelId, messageId } = req.params;
    const { content, type = 'text' } = req.body;
    const replyId = uuidv4();

    await query(
      `INSERT INTO messages (id, channel_id, user_id, content, type, parent_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [replyId, channelId, req.user.id, content, type, messageId]
    );

    const reply = await getOne(`
      SELECT m.*, u.display_name as user_name, u.avatar as user_avatar
      FROM messages m
      INNER JOIN users u ON m.user_id = u.id
      WHERE m.id = $1
    `, [replyId]);

    res.status(201).json({
      id: reply.id,
      channelId: reply.channel_id,
      userId: reply.user_id,
      userName: reply.user_name,
      content: reply.content,
      type: reply.type,
      parentId: reply.parent_id,
      createdAt: reply.created_at,
    });
  } catch (error) {
    console.error('Reply error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// GET /api/chat/channels/:channelId/messages/:messageId/thread
router.get('/channels/:channelId/messages/:messageId/thread', async (req, res) => {
  try {
    const { messageId } = req.params;

    const replies = await getAll(`
      SELECT m.*, u.display_name as user_name, u.avatar as user_avatar
      FROM messages m
      INNER JOIN users u ON m.user_id = u.id
      WHERE m.parent_id = $1
      ORDER BY m.created_at ASC
    `, [messageId]);

    res.json(replies.map(r => ({
      id: r.id,
      channelId: r.channel_id,
      userId: r.user_id,
      userName: r.user_name,
      content: r.content,
      type: r.type,
      createdAt: r.created_at,
    })));
  } catch (error) {
    console.error('Get thread error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/chat/channels/:channelId/upload
router.post('/channels/:channelId/upload', upload.single('file'), (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: 'No file uploaded' });
    }

    const fileUrl = `/uploads/${req.file.filename}`;
    res.json({
      url: fileUrl,
      filename: req.file.originalname,
      size: req.file.size,
      mimetype: req.file.mimetype,
    });
  } catch (error) {
    console.error('Upload error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/chat/dm - Create or get direct message channel
router.post('/dm', async (req, res) => {
  try {
    const { userId } = req.body;
    
    if (!userId) {
      return res.status(400).json({ message: 'User ID required' });
    }

    if (userId === req.user.id) {
      return res.status(400).json({ message: 'Cannot DM yourself' });
    }

    // Check if DM channel already exists between these two users
    const existingChannel = await getOne(`
      SELECT c.* FROM channels c
      INNER JOIN channel_members cm1 ON c.id = cm1.channel_id AND cm1.user_id = $1
      INNER JOIN channel_members cm2 ON c.id = cm2.channel_id AND cm2.user_id = $2
      WHERE c.type = 'dm'
      AND (SELECT COUNT(*) FROM channel_members WHERE channel_id = c.id) = 2
    `, [req.user.id, userId]);

    if (existingChannel) {
      return res.json({ 
        channelId: existingChannel.id, 
        name: existingChannel.name,
        isNew: false 
      });
    }

    // Get the other user's info for the channel name
    const otherUser = await getOne('SELECT id, display_name, email FROM users WHERE id = $1', [userId]);
    if (!otherUser) {
      return res.status(404).json({ message: 'User not found' });
    }

    // Create new DM channel
    const channelId = uuidv4();
    const channelName = `dm-${req.user.id.slice(0, 8)}-${userId.slice(0, 8)}`;

    await query(
      `INSERT INTO channels (id, name, type, created_by) VALUES ($1, $2, 'dm', $3)`,
      [channelId, channelName, req.user.id]
    );

    // Add both users as members
    await query(
      `INSERT INTO channel_members (channel_id, user_id) VALUES ($1, $2), ($1, $3)`,
      [channelId, req.user.id, userId]
    );

    res.status(201).json({ 
      channelId, 
      name: otherUser.display_name || otherUser.email,
      isNew: true 
    });
  } catch (error) {
    console.error('Create DM error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
