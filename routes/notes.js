/**
 * Notes Routes - PostgreSQL
 */

const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { query, getOne, getAll } = require('../database/db');
const { authenticate } = require('../middleware/auth');

const router = express.Router();

// All routes require authentication
router.use(authenticate);

// GET /api/notes
router.get('/', async (req, res) => {
  try {
    const notes = await getAll(`
      SELECT * FROM notes
      WHERE user_id = $1
      ORDER BY updated_at DESC
    `, [req.user.id]);

    res.json(notes.map(n => ({
      id: n.id,
      userId: n.user_id,
      title: n.title,
      content: n.content,
      tags: n.tags || [],
      createdAt: n.created_at,
      updatedAt: n.updated_at,
    })));
  } catch (error) {
    console.error('Get notes error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/notes
router.post('/', async (req, res) => {
  try {
    const { title, content, tags = [] } = req.body;
    const noteId = uuidv4();

    await query(
      `INSERT INTO notes (id, user_id, title, content, tags)
       VALUES ($1, $2, $3, $4, $5)`,
      [noteId, req.user.id, title, content || '', JSON.stringify(tags)]
    );

    const note = await getOne('SELECT * FROM notes WHERE id = $1', [noteId]);
    res.status(201).json({
      id: note.id,
      userId: note.user_id,
      title: note.title,
      content: note.content,
      tags: note.tags || [],
      createdAt: note.created_at,
      updatedAt: note.updated_at,
    });
  } catch (error) {
    console.error('Create note error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// PUT /api/notes/:noteId
router.put('/:noteId', async (req, res) => {
  try {
    const { noteId } = req.params;
    const { title, content, tags } = req.body;

    // Check ownership
    const existing = await getOne(
      'SELECT * FROM notes WHERE id = $1 AND user_id = $2',
      [noteId, req.user.id]
    );

    if (!existing) {
      return res.status(404).json({ message: 'Note not found' });
    }

    const updates = [];
    const params = [];
    let paramIndex = 1;

    if (title !== undefined) {
      updates.push(`title = $${paramIndex++}`);
      params.push(title);
    }
    if (content !== undefined) {
      updates.push(`content = $${paramIndex++}`);
      params.push(content);
    }
    if (tags !== undefined) {
      updates.push(`tags = $${paramIndex++}`);
      params.push(JSON.stringify(tags));
    }

    updates.push(`updated_at = NOW()`);
    params.push(noteId);

    await query(
      `UPDATE notes SET ${updates.join(', ')} WHERE id = $${paramIndex}`,
      params
    );

    const note = await getOne('SELECT * FROM notes WHERE id = $1', [noteId]);
    res.json({
      id: note.id,
      userId: note.user_id,
      title: note.title,
      content: note.content,
      tags: note.tags || [],
      createdAt: note.created_at,
      updatedAt: note.updated_at,
    });
  } catch (error) {
    console.error('Update note error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// DELETE /api/notes/:noteId
router.delete('/:noteId', async (req, res) => {
  try {
    const { noteId } = req.params;

    const result = await query(
      'DELETE FROM notes WHERE id = $1 AND user_id = $2',
      [noteId, req.user.id]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ message: 'Note not found' });
    }

    res.json({ message: 'Note deleted' });
  } catch (error) {
    console.error('Delete note error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
