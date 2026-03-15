/**
 * Friends Routes - PostgreSQL
 */

const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { query, getOne, getAll } = require('../database/db');
const { authenticate } = require('../middleware/auth');

const router = express.Router();

// All routes require authentication
router.use(authenticate);

// GET /api/friends - Get user's friends list
router.get('/', async (req, res) => {
  try {
    const friends = await getAll(`
      SELECT u.id, u.email, u.display_name, u.avatar, u.status, f.created_at as friends_since
      FROM friendships f
      JOIN users u ON (
        CASE 
          WHEN f.user_id = $1 THEN f.friend_id = u.id
          ELSE f.user_id = u.id
        END
      )
      WHERE f.user_id = $1 OR f.friend_id = $1
    `, [req.user.id]);

    res.json(friends);
  } catch (error) {
    console.error('Get friends error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// GET /api/friends/requests - Get pending friend requests
router.get('/requests', async (req, res) => {
  try {
    // Incoming requests
    const incoming = await getAll(`
      SELECT fr.id, fr.status, fr.created_at,
             u.id as user_id, u.email, u.display_name, u.avatar
      FROM friend_requests fr
      JOIN users u ON fr.from_user_id = u.id
      WHERE fr.to_user_id = $1 AND fr.status = 'pending'
      ORDER BY fr.created_at DESC
    `, [req.user.id]);

    // Outgoing requests
    const outgoing = await getAll(`
      SELECT fr.id, fr.status, fr.created_at,
             u.id as user_id, u.email, u.display_name, u.avatar
      FROM friend_requests fr
      JOIN users u ON fr.to_user_id = u.id
      WHERE fr.from_user_id = $1 AND fr.status = 'pending'
      ORDER BY fr.created_at DESC
    `, [req.user.id]);

    res.json({ incoming, outgoing });
  } catch (error) {
    console.error('Get friend requests error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/friends/request - Send friend request
router.post('/request', async (req, res) => {
  try {
    const { userId, email } = req.body;
    let targetUserId = userId;

    // If email provided, find user by email
    if (!targetUserId && email) {
      const user = await getOne('SELECT id FROM users WHERE email = $1', [email]);
      if (!user) {
        return res.status(404).json({ message: 'User not found' });
      }
      targetUserId = user.id;
    }

    if (!targetUserId) {
      return res.status(400).json({ message: 'User ID or email required' });
    }

    // Can't friend yourself
    if (targetUserId === req.user.id) {
      return res.status(400).json({ message: 'Cannot send friend request to yourself' });
    }

    // Check if already friends
    const existingFriendship = await getOne(`
      SELECT id FROM friendships 
      WHERE (user_id = $1 AND friend_id = $2) OR (user_id = $2 AND friend_id = $1)
    `, [req.user.id, targetUserId]);

    if (existingFriendship) {
      return res.status(400).json({ message: 'Already friends with this user' });
    }

    // Check if request already exists
    const existingRequest = await getOne(`
      SELECT id, status FROM friend_requests 
      WHERE (from_user_id = $1 AND to_user_id = $2) OR (from_user_id = $2 AND to_user_id = $1)
    `, [req.user.id, targetUserId]);

    if (existingRequest) {
      if (existingRequest.status === 'pending') {
        // If they sent us a request, auto-accept
        if (existingRequest.from_user_id === targetUserId) {
          const friendshipId = uuidv4();
          await query(`
            INSERT INTO friendships (id, user_id, friend_id) VALUES ($1, $2, $3)
          `, [friendshipId, req.user.id, targetUserId]);
          
          await query(`
            UPDATE friend_requests SET status = 'accepted' WHERE id = $1
          `, [existingRequest.id]);

          return res.json({ message: 'Friend request accepted', friendshipId });
        }
        return res.status(400).json({ message: 'Friend request already pending' });
      }
      return res.status(400).json({ message: 'Friend request already exists' });
    }

    // Create friend request
    const requestId = uuidv4();
    await query(`
      INSERT INTO friend_requests (id, from_user_id, to_user_id) VALUES ($1, $2, $3)
    `, [requestId, req.user.id, targetUserId]);

    res.status(201).json({ message: 'Friend request sent', requestId });
  } catch (error) {
    console.error('Send friend request error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/friends/accept/:id - Accept friend request
router.post('/accept/:id', async (req, res) => {
  try {
    const { id } = req.params;

    const request = await getOne(`
      SELECT * FROM friend_requests WHERE id = $1 AND to_user_id = $2 AND status = 'pending'
    `, [id, req.user.id]);

    if (!request) {
      return res.status(404).json({ message: 'Friend request not found' });
    }

    // Create friendship
    const friendshipId = uuidv4();
    await query(`
      INSERT INTO friendships (id, user_id, friend_id) VALUES ($1, $2, $3)
    `, [friendshipId, req.user.id, request.from_user_id]);

    // Update request status
    await query(`
      UPDATE friend_requests SET status = 'accepted' WHERE id = $1
    `, [id]);

    res.json({ message: 'Friend request accepted', friendshipId });
  } catch (error) {
    console.error('Accept friend request error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/friends/reject/:id - Reject friend request
router.post('/reject/:id', async (req, res) => {
  try {
    const { id } = req.params;

    const request = await getOne(`
      SELECT * FROM friend_requests WHERE id = $1 AND to_user_id = $2 AND status = 'pending'
    `, [id, req.user.id]);

    if (!request) {
      return res.status(404).json({ message: 'Friend request not found' });
    }

    // Update request status
    await query(`
      UPDATE friend_requests SET status = 'rejected' WHERE id = $1
    `, [id]);

    res.json({ message: 'Friend request rejected' });
  } catch (error) {
    console.error('Reject friend request error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// DELETE /api/friends/:id - Remove friend
router.delete('/:id', async (req, res) => {
  try {
    const { id } = req.params;

    const result = await query(`
      DELETE FROM friendships 
      WHERE (user_id = $1 AND friend_id = $2) OR (user_id = $2 AND friend_id = $1)
    `, [req.user.id, id]);

    if (result.rowCount === 0) {
      return res.status(404).json({ message: 'Friendship not found' });
    }

    res.json({ message: 'Friend removed' });
  } catch (error) {
    console.error('Remove friend error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// GET /api/friends/search - Search users
router.get('/search', async (req, res) => {
  try {
    const { q } = req.query;

    if (!q || q.length < 2) {
      return res.status(400).json({ message: 'Search query must be at least 2 characters' });
    }

    const users = await getAll(`
      SELECT id, email, display_name, avatar, status
      FROM users
      WHERE id != $1 AND (
        LOWER(email) LIKE $2 OR LOWER(display_name) LIKE $2
      )
      LIMIT 20
    `, [req.user.id, `%${q.toLowerCase()}%`]);

    // Add friendship status to each user
    for (const user of users) {
      const friendship = await getOne(`
        SELECT id FROM friendships 
        WHERE (user_id = $1 AND friend_id = $2) OR (user_id = $2 AND friend_id = $1)
      `, [req.user.id, user.id]);
      
      const pendingRequest = await getOne(`
        SELECT id, from_user_id FROM friend_requests 
        WHERE ((from_user_id = $1 AND to_user_id = $2) OR (from_user_id = $2 AND to_user_id = $1))
        AND status = 'pending'
      `, [req.user.id, user.id]);

      if (friendship) {
        user.friendStatus = 'friends';
      } else if (pendingRequest) {
        user.friendStatus = pendingRequest.from_user_id === req.user.id ? 'pending_sent' : 'pending_received';
        user.requestId = pendingRequest.id;
      } else {
        user.friendStatus = 'none';
      }
    }

    res.json(users);
  } catch (error) {
    console.error('Search users error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
