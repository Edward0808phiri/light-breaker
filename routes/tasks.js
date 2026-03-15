/**
 * Tasks Routes - PostgreSQL
 */

const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { query, getOne, getAll } = require('../database/db');
const { authenticate } = require('../middleware/auth');

const router = express.Router();

// All routes require authentication
router.use(authenticate);

// GET /api/tasks
router.get('/', async (req, res) => {
  try {
    const tasks = await getAll(`
      SELECT t.*,
        (SELECT COUNT(*) FROM subtasks WHERE task_id = t.id AND task_type = 'personal') as total_subtasks,
        (SELECT COUNT(*) FROM subtasks WHERE task_id = t.id AND task_type = 'personal' AND completed = true) as completed_subtasks
      FROM tasks t
      WHERE t.user_id = $1
      ORDER BY 
        CASE WHEN t.completed = true THEN 1 ELSE 0 END,
        CASE t.priority
          WHEN 'high' THEN 1
          WHEN 'medium' THEN 2
          WHEN 'low' THEN 3
        END,
        t.deadline ASC NULLS LAST,
        t.created_at DESC
    `, [req.user.id]);

    res.json(tasks.map(t => ({
      id: t.id,
      userId: t.user_id,
      title: t.title,
      description: t.description,
      priority: t.priority,
      deadline: t.deadline,
      completed: t.completed,
      createdAt: t.created_at,
      updatedAt: t.updated_at,
      messageId: t.message_id,
      channelId: t.channel_id,
      totalSubtasks: parseInt(t.total_subtasks) || 0,
      completedSubtasks: parseInt(t.completed_subtasks) || 0,
    })));
  } catch (error) {
    console.error('Get tasks error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/tasks
router.post('/', async (req, res) => {
  try {
    const { title, description, priority = 'medium', deadline } = req.body;
    const taskId = uuidv4();

    await query(
      `INSERT INTO tasks (id, user_id, title, description, priority, deadline)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [taskId, req.user.id, title, description || '', priority, deadline || null]
    );

    const task = await getOne('SELECT * FROM tasks WHERE id = $1', [taskId]);
    res.status(201).json({
      id: task.id,
      userId: task.user_id,
      title: task.title,
      description: task.description,
      priority: task.priority,
      deadline: task.deadline,
      completed: task.completed,
      createdAt: task.created_at,
      updatedAt: task.updated_at,
    });
  } catch (error) {
    console.error('Create task error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// PUT /api/tasks/:taskId
router.put('/:taskId', async (req, res) => {
  try {
    const { taskId } = req.params;
    const { title, description, priority, deadline, completed } = req.body;

    // Check ownership
    const existing = await getOne(
      'SELECT * FROM tasks WHERE id = $1 AND user_id = $2',
      [taskId, req.user.id]
    );

    if (!existing) {
      return res.status(404).json({ message: 'Task not found' });
    }

    const updates = [];
    const params = [];
    let paramIndex = 1;

    if (title !== undefined) {
      updates.push(`title = $${paramIndex++}`);
      params.push(title);
    }
    if (description !== undefined) {
      updates.push(`description = $${paramIndex++}`);
      params.push(description);
    }
    if (priority !== undefined) {
      updates.push(`priority = $${paramIndex++}`);
      params.push(priority);
    }
    if (deadline !== undefined) {
      updates.push(`deadline = $${paramIndex++}`);
      params.push(deadline);
    }
    if (completed !== undefined) {
      updates.push(`completed = $${paramIndex++}`);
      params.push(completed);
    }

    updates.push(`updated_at = NOW()`);
    params.push(taskId);

    await query(
      `UPDATE tasks SET ${updates.join(', ')} WHERE id = $${paramIndex}`,
      params
    );

    const task = await getOne('SELECT * FROM tasks WHERE id = $1', [taskId]);
    res.json({
      id: task.id,
      userId: task.user_id,
      title: task.title,
      description: task.description,
      priority: task.priority,
      deadline: task.deadline,
      completed: task.completed,
      createdAt: task.created_at,
      updatedAt: task.updated_at,
    });
  } catch (error) {
    console.error('Update task error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// DELETE /api/tasks/:taskId
router.delete('/:taskId', async (req, res) => {
  try {
    const { taskId } = req.params;

    const result = await query(
      'DELETE FROM tasks WHERE id = $1 AND user_id = $2',
      [taskId, req.user.id]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ message: 'Task not found' });
    }

    res.json({ message: 'Task deleted' });
  } catch (error) {
    console.error('Delete task error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/tasks/from-message
router.post('/from-message', async (req, res) => {
  try {
    const { messageId, channelId } = req.body;

    const message = await getOne('SELECT * FROM messages WHERE id = $1', [messageId]);

    if (!message) {
      return res.status(404).json({ message: 'Message not found' });
    }

    const taskId = uuidv4();

    await query(
      `INSERT INTO tasks (id, user_id, title, description, message_id, channel_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [taskId, req.user.id, message.content.slice(0, 100), message.content, messageId, channelId]
    );

    const task = await getOne('SELECT * FROM tasks WHERE id = $1', [taskId]);
    res.status(201).json({
      id: task.id,
      userId: task.user_id,
      title: task.title,
      description: task.description,
      priority: task.priority,
      deadline: task.deadline,
      completed: task.completed,
      createdAt: task.created_at,
      messageId: task.message_id,
      channelId: task.channel_id,
    });
  } catch (error) {
    console.error('Create task from message error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// ============= SUBTASK ROUTES FOR PERSONAL TASKS =============

// GET /api/tasks/:taskId/subtasks - Get subtasks for a personal task
router.get('/:taskId/subtasks', async (req, res) => {
  try {
    const { taskId } = req.params;

    // Verify ownership
    const task = await getOne(
      'SELECT * FROM tasks WHERE id = $1 AND user_id = $2',
      [taskId, req.user.id]
    );

    if (!task) {
      return res.status(404).json({ message: 'Task not found' });
    }

    const subtasks = await getAll(`
      SELECT * FROM subtasks
      WHERE task_id = $1 AND task_type = 'personal'
      ORDER BY sort_order
    `, [taskId]);

    res.json(subtasks.map(s => ({
      id: s.id,
      taskId: s.task_id,
      title: s.title,
      completed: s.completed,
      sortOrder: s.sort_order,
    })));
  } catch (error) {
    console.error('Get subtasks error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/tasks/:taskId/subtasks - Add a subtask to a personal task
router.post('/:taskId/subtasks', async (req, res) => {
  try {
    const { taskId } = req.params;
    const { title } = req.body;

    // Verify ownership
    const task = await getOne(
      'SELECT * FROM tasks WHERE id = $1 AND user_id = $2',
      [taskId, req.user.id]
    );

    if (!task) {
      return res.status(404).json({ message: 'Task not found' });
    }

    if (!title) {
      return res.status(400).json({ message: 'Title is required' });
    }

    // Get max sort order
    const maxOrder = await getOne(
      'SELECT COALESCE(MAX(sort_order), -1) as max_order FROM subtasks WHERE task_id = $1',
      [taskId]
    );

    const subtaskId = uuidv4();
    await query(
      `INSERT INTO subtasks (id, task_id, task_type, title, sort_order)
       VALUES ($1, $2, 'personal', $3, $4)`,
      [subtaskId, taskId, title, (maxOrder.max_order || 0) + 1]
    );

    const subtask = await getOne('SELECT * FROM subtasks WHERE id = $1', [subtaskId]);

    res.status(201).json({
      id: subtask.id,
      taskId: subtask.task_id,
      title: subtask.title,
      completed: subtask.completed,
      sortOrder: subtask.sort_order,
    });
  } catch (error) {
    console.error('Create subtask error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// PUT /api/tasks/:taskId/subtasks/:subtaskId - Toggle/update a subtask
router.put('/:taskId/subtasks/:subtaskId', async (req, res) => {
  try {
    const { taskId, subtaskId } = req.params;
    const { title, completed, sortOrder } = req.body;

    // Verify ownership
    const task = await getOne(
      'SELECT * FROM tasks WHERE id = $1 AND user_id = $2',
      [taskId, req.user.id]
    );

    if (!task) {
      return res.status(404).json({ message: 'Task not found' });
    }

    const existing = await getOne(
      'SELECT * FROM subtasks WHERE id = $1 AND task_id = $2',
      [subtaskId, taskId]
    );

    if (!existing) {
      return res.status(404).json({ message: 'Subtask not found' });
    }

    const updates = [];
    const params = [];
    let paramIndex = 1;

    if (title !== undefined) {
      updates.push(`title = $${paramIndex++}`);
      params.push(title);
    }
    if (completed !== undefined) {
      updates.push(`completed = $${paramIndex++}`);
      params.push(completed);
      if (completed) {
        updates.push(`completed_by = $${paramIndex++}`);
        params.push(req.user.id);
        updates.push(`completed_at = NOW()`);
      } else {
        updates.push(`completed_by = NULL`);
        updates.push(`completed_at = NULL`);
      }
    }
    if (sortOrder !== undefined) {
      updates.push(`sort_order = $${paramIndex++}`);
      params.push(sortOrder);
    }

    params.push(subtaskId);

    await query(
      `UPDATE subtasks SET ${updates.join(', ')} WHERE id = $${paramIndex}`,
      params
    );

    const subtask = await getOne('SELECT * FROM subtasks WHERE id = $1', [subtaskId]);

    res.json({
      id: subtask.id,
      taskId: subtask.task_id,
      title: subtask.title,
      completed: subtask.completed,
      sortOrder: subtask.sort_order,
    });
  } catch (error) {
    console.error('Update subtask error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// DELETE /api/tasks/:taskId/subtasks/:subtaskId - Delete a subtask
router.delete('/:taskId/subtasks/:subtaskId', async (req, res) => {
  try {
    const { taskId, subtaskId } = req.params;

    // Verify ownership
    const task = await getOne(
      'SELECT * FROM tasks WHERE id = $1 AND user_id = $2',
      [taskId, req.user.id]
    );

    if (!task) {
      return res.status(404).json({ message: 'Task not found' });
    }

    const result = await query(
      'DELETE FROM subtasks WHERE id = $1 AND task_id = $2',
      [subtaskId, taskId]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ message: 'Subtask not found' });
    }

    res.json({ message: 'Subtask deleted' });
  } catch (error) {
    console.error('Delete subtask error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
