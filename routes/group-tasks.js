/**
 * Group Tasks Routes - PostgreSQL
 * Shared tasks within a workspace that all members can see, assign, and complete
 */

const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { query, getOne, getAll } = require('../database/db');
const { authenticate } = require('../middleware/auth');

const router = express.Router();

// All routes require authentication
router.use(authenticate);

// Helper: Check workspace access (owner OR member)
async function checkWorkspaceAccess(workspaceId, userId) {
  // Check if owner
  const workspace = await getOne(
    'SELECT * FROM workspaces WHERE id = $1 AND owner_id = $2',
    [workspaceId, userId]
  );
  if (workspace) return true;

  // Check if member
  const member = await getOne(
    'SELECT * FROM workspace_members WHERE workspace_id = $1 AND user_id = $2',
    [workspaceId, userId]
  );
  return !!member;
}

// GET /api/group-tasks/:workspaceId - Get all group tasks for a workspace
router.get('/:workspaceId', async (req, res) => {
  try {
    const { workspaceId } = req.params;

    if (!(await checkWorkspaceAccess(workspaceId, req.user.id))) {
      return res.status(403).json({ message: 'Access denied' });
    }

    const tasks = await getAll(`
      SELECT gt.*, 
        u1.display_name as created_by_name,
        u2.display_name as assigned_to_name,
        (SELECT COUNT(*) FROM subtasks WHERE task_id = gt.id AND task_type = 'group') as total_subtasks,
        (SELECT COUNT(*) FROM subtasks WHERE task_id = gt.id AND task_type = 'group' AND completed = true) as completed_subtasks
      FROM group_tasks gt
      LEFT JOIN users u1 ON gt.created_by = u1.id
      LEFT JOIN users u2 ON gt.assigned_to = u2.id
      WHERE gt.workspace_id = $1
      ORDER BY 
        CASE WHEN gt.completed = true THEN 1 ELSE 0 END,
        CASE gt.priority
          WHEN 'urgent' THEN 0
          WHEN 'high' THEN 1
          WHEN 'medium' THEN 2
          WHEN 'low' THEN 3
        END,
        gt.deadline ASC NULLS LAST,
        gt.created_at DESC
    `, [workspaceId]);

    res.json(tasks.map(t => ({
      id: t.id,
      workspaceId: t.workspace_id,
      title: t.title,
      description: t.description,
      priority: t.priority,
      deadline: t.deadline,
      completed: t.completed,
      createdBy: t.created_by,
      createdByName: t.created_by_name,
      assignedTo: t.assigned_to,
      assignedToName: t.assigned_to_name,
      createdAt: t.created_at,
      updatedAt: t.updated_at,
      totalSubtasks: parseInt(t.total_subtasks) || 0,
      completedSubtasks: parseInt(t.completed_subtasks) || 0,
    })));
  } catch (error) {
    console.error('Get group tasks error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/group-tasks/:workspaceId - Create a group task
router.post('/:workspaceId', async (req, res) => {
  try {
    const { workspaceId } = req.params;
    const { title, description, priority = 'medium', deadline, assignedTo, subtasks } = req.body;

    if (!(await checkWorkspaceAccess(workspaceId, req.user.id))) {
      return res.status(403).json({ message: 'Access denied' });
    }

    if (!title) {
      return res.status(400).json({ message: 'Title is required' });
    }

    const taskId = uuidv4();

    await query(
      `INSERT INTO group_tasks (id, workspace_id, title, description, priority, deadline, created_by, assigned_to)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [taskId, workspaceId, title, description || '', priority, deadline || null, req.user.id, assignedTo || null]
    );

    // Create subtasks if provided
    if (subtasks && Array.isArray(subtasks)) {
      for (let i = 0; i < subtasks.length; i++) {
        const subtaskId = uuidv4();
        await query(
          `INSERT INTO subtasks (id, task_id, task_type, title, sort_order)
           VALUES ($1, $2, 'group', $3, $4)`,
          [subtaskId, taskId, subtasks[i].title || subtasks[i], i]
        );
      }
    }

    const task = await getOne(`
      SELECT gt.*, 
        u1.display_name as created_by_name,
        u2.display_name as assigned_to_name
      FROM group_tasks gt
      LEFT JOIN users u1 ON gt.created_by = u1.id
      LEFT JOIN users u2 ON gt.assigned_to = u2.id
      WHERE gt.id = $1
    `, [taskId]);

    // Send notification if task is assigned to someone
    if (assignedTo && assignedTo !== req.user.id) {
      const { createNotification } = require('./notifications');
      const workspace = await getOne('SELECT name FROM workspaces WHERE id = $1', [workspaceId]);
      const creator = await getOne('SELECT display_name FROM users WHERE id = $1', [req.user.id]);
      
      await createNotification(
        assignedTo,
        'task_assigned',
        'Task Assigned to You',
        `${creator.display_name || 'Someone'} assigned you a task: "${title}" in ${workspace.name}`,
        { workspaceId, taskId, taskTitle: title }
      );
    }

    const taskSubtasks = await getAll(
      'SELECT * FROM subtasks WHERE task_id = $1 ORDER BY sort_order',
      [taskId]
    );

    res.status(201).json({
      id: task.id,
      workspaceId: task.workspace_id,
      title: task.title,
      description: task.description,
      priority: task.priority,
      deadline: task.deadline,
      completed: task.completed,
      createdBy: task.created_by,
      createdByName: task.created_by_name,
      assignedTo: task.assigned_to,
      assignedToName: task.assigned_to_name,
      createdAt: task.created_at,
      subtasks: taskSubtasks.map(s => ({
        id: s.id,
        title: s.title,
        completed: s.completed,
        sortOrder: s.sort_order,
      })),
    });
  } catch (error) {
    console.error('Create group task error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// PUT /api/group-tasks/:workspaceId/:taskId - Update a group task
router.put('/:workspaceId/:taskId', async (req, res) => {
  try {
    const { workspaceId, taskId } = req.params;
    const { title, description, priority, deadline, completed, assignedTo } = req.body;

    if (!(await checkWorkspaceAccess(workspaceId, req.user.id))) {
      return res.status(403).json({ message: 'Access denied' });
    }

    const existing = await getOne(
      'SELECT * FROM group_tasks WHERE id = $1 AND workspace_id = $2',
      [taskId, workspaceId]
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
    if (assignedTo !== undefined) {
      updates.push(`assigned_to = $${paramIndex++}`);
      params.push(assignedTo);
    }

    updates.push(`updated_at = NOW()`);
    params.push(taskId);

    await query(
      `UPDATE group_tasks SET ${updates.join(', ')} WHERE id = $${paramIndex}`,
      params
    );

    const task = await getOne(`
      SELECT gt.*, 
        u1.display_name as created_by_name,
        u2.display_name as assigned_to_name
      FROM group_tasks gt
      LEFT JOIN users u1 ON gt.created_by = u1.id
      LEFT JOIN users u2 ON gt.assigned_to = u2.id
      WHERE gt.id = $1
    `, [taskId]);

    res.json({
      id: task.id,
      workspaceId: task.workspace_id,
      title: task.title,
      description: task.description,
      priority: task.priority,
      deadline: task.deadline,
      completed: task.completed,
      createdBy: task.created_by,
      createdByName: task.created_by_name,
      assignedTo: task.assigned_to,
      assignedToName: task.assigned_to_name,
      createdAt: task.created_at,
      updatedAt: task.updated_at,
    });
  } catch (error) {
    console.error('Update group task error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// DELETE /api/group-tasks/:workspaceId/:taskId - Delete a group task
router.delete('/:workspaceId/:taskId', async (req, res) => {
  try {
    const { workspaceId, taskId } = req.params;

    if (!(await checkWorkspaceAccess(workspaceId, req.user.id))) {
      return res.status(403).json({ message: 'Access denied' });
    }

    // Delete subtasks first
    await query('DELETE FROM subtasks WHERE task_id = $1 AND task_type = $2', [taskId, 'group']);

    const result = await query(
      'DELETE FROM group_tasks WHERE id = $1 AND workspace_id = $2',
      [taskId, workspaceId]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ message: 'Task not found' });
    }

    res.json({ message: 'Group task deleted' });
  } catch (error) {
    console.error('Delete group task error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// ============= SUBTASK ROUTES =============

// GET /api/group-tasks/:workspaceId/:taskId/subtasks - Get subtasks for a task
router.get('/:workspaceId/:taskId/subtasks', async (req, res) => {
  try {
    const { workspaceId, taskId } = req.params;

    if (!(await checkWorkspaceAccess(workspaceId, req.user.id))) {
      return res.status(403).json({ message: 'Access denied' });
    }

    const subtasks = await getAll(`
      SELECT s.*, u.display_name as completed_by_name
      FROM subtasks s
      LEFT JOIN users u ON s.completed_by = u.id
      WHERE s.task_id = $1 AND s.task_type = 'group'
      ORDER BY s.sort_order
    `, [taskId]);

    res.json(subtasks.map(s => ({
      id: s.id,
      taskId: s.task_id,
      title: s.title,
      completed: s.completed,
      completedBy: s.completed_by,
      completedByName: s.completed_by_name,
      completedAt: s.completed_at,
      sortOrder: s.sort_order,
    })));
  } catch (error) {
    console.error('Get subtasks error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/group-tasks/:workspaceId/:taskId/subtasks - Add a subtask
router.post('/:workspaceId/:taskId/subtasks', async (req, res) => {
  try {
    const { workspaceId, taskId } = req.params;
    const { title } = req.body;

    if (!(await checkWorkspaceAccess(workspaceId, req.user.id))) {
      return res.status(403).json({ message: 'Access denied' });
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
       VALUES ($1, $2, 'group', $3, $4)`,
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

// PUT /api/group-tasks/:workspaceId/:taskId/subtasks/:subtaskId - Toggle/update subtask
router.put('/:workspaceId/:taskId/subtasks/:subtaskId', async (req, res) => {
  try {
    const { workspaceId, taskId, subtaskId } = req.params;
    const { title, completed, sortOrder } = req.body;

    if (!(await checkWorkspaceAccess(workspaceId, req.user.id))) {
      return res.status(403).json({ message: 'Access denied' });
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

    const subtask = await getOne(`
      SELECT s.*, u.display_name as completed_by_name
      FROM subtasks s
      LEFT JOIN users u ON s.completed_by = u.id
      WHERE s.id = $1
    `, [subtaskId]);

    res.json({
      id: subtask.id,
      taskId: subtask.task_id,
      title: subtask.title,
      completed: subtask.completed,
      completedBy: subtask.completed_by,
      completedByName: subtask.completed_by_name,
      completedAt: subtask.completed_at,
      sortOrder: subtask.sort_order,
    });
  } catch (error) {
    console.error('Update subtask error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// DELETE /api/group-tasks/:workspaceId/:taskId/subtasks/:subtaskId - Delete subtask
router.delete('/:workspaceId/:taskId/subtasks/:subtaskId', async (req, res) => {
  try {
    const { workspaceId, taskId, subtaskId } = req.params;

    if (!(await checkWorkspaceAccess(workspaceId, req.user.id))) {
      return res.status(403).json({ message: 'Access denied' });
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
