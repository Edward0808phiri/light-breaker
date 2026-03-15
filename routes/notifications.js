/**
 * Notifications Routes - PostgreSQL
 */

const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { query, getOne, getAll } = require('../database/db');
const { authenticate } = require('../middleware/auth');

const router = express.Router();

router.use(authenticate);

// GET /api/notifications - Get all notifications for the user
router.get('/', async (req, res) => {
  try {
    const notifications = await getAll(`
      SELECT * FROM notifications
      WHERE user_id = $1
      ORDER BY created_at DESC
      LIMIT 50
    `, [req.user.id]);

    res.json(notifications.map(n => ({
      id: n.id,
      type: n.type,
      title: n.title,
      message: n.message,
      data: n.data,
      read: n.read,
      createdAt: n.created_at,
    })));
  } catch (error) {
    console.error('Get notifications error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// GET /api/notifications/unread-count - Get unread count
router.get('/unread-count', async (req, res) => {
  try {
    const result = await getOne(
      'SELECT COUNT(*) as count FROM notifications WHERE user_id = $1 AND read = false',
      [req.user.id]
    );
    res.json({ count: parseInt(result.count) || 0 });
  } catch (error) {
    console.error('Get unread count error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// PUT /api/notifications/:notificationId/read - Mark as read
router.put('/:notificationId/read', async (req, res) => {
  try {
    const { notificationId } = req.params;

    await query(
      'UPDATE notifications SET read = true WHERE id = $1 AND user_id = $2',
      [notificationId, req.user.id]
    );

    res.json({ message: 'Marked as read' });
  } catch (error) {
    console.error('Mark read error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// PUT /api/notifications/read-all - Mark all as read
router.put('/read-all', async (req, res) => {
  try {
    await query(
      'UPDATE notifications SET read = true WHERE user_id = $1',
      [req.user.id]
    );
    res.json({ message: 'All marked as read' });
  } catch (error) {
    console.error('Mark all read error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// DELETE /api/notifications/:notificationId - Delete notification
router.delete('/:notificationId', async (req, res) => {
  try {
    const { notificationId } = req.params;

    await query(
      'DELETE FROM notifications WHERE id = $1 AND user_id = $2',
      [notificationId, req.user.id]
    );

    res.json({ message: 'Notification deleted' });
  } catch (error) {
    console.error('Delete notification error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Helper function to create notification (exported for use in other routes)
async function createNotification(userId, type, title, message, data = {}) {
  const id = uuidv4();
  await query(
    `INSERT INTO notifications (id, user_id, type, title, message, data)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, userId, type, title, message, JSON.stringify(data)]
  );
  return id;
}

module.exports = router;
module.exports.createNotification = createNotification;
