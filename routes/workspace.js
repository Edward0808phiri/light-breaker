/**
 * Workspace Routes - PostgreSQL
 */

const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { query, getOne, getAll } = require('../database/db');
const { authenticate } = require('../middleware/auth');

const router = express.Router();

// All routes require authentication
router.use(authenticate);

// GET /api/workspaces
router.get('/', async (req, res) => {
  try {
    // Get owned workspaces AND workspaces where user is a member
    const workspaces = await getAll(`
      SELECT w.*, 
        CASE WHEN w.owner_id = $1 THEN 'owner' ELSE 'member' END as user_role,
        (SELECT COUNT(*) FROM workspace_members WHERE workspace_id = w.id) as member_count
      FROM workspaces w
      LEFT JOIN workspace_members wm ON w.id = wm.workspace_id AND wm.user_id = $1
      WHERE w.owner_id = $1 OR wm.user_id = $1
      ORDER BY w.created_at DESC
    `, [req.user.id]);

    res.json(workspaces.map(w => ({
      id: w.id,
      name: w.name,
      description: w.description,
      ownerId: w.owner_id,
      userRole: w.user_role,
      memberCount: parseInt(w.member_count) || 0,
      createdAt: w.created_at,
    })));
  } catch (error) {
    console.error('Get workspaces error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/workspaces
router.post('/', async (req, res) => {
  try {
    const { name, description } = req.body;

    if (!name) {
      return res.status(400).json({ message: 'Name is required' });
    }

    const workspaceId = uuidv4();

    await query(
      `INSERT INTO workspaces (id, name, description, owner_id) VALUES ($1, $2, $3, $4)`,
      [workspaceId, name, description || '', req.user.id]
    );

    // Create default general channel
    const channelId = uuidv4();
    await query(
      `INSERT INTO channels (id, name, workspace_id, created_by) VALUES ($1, $2, $3, $4)`,
      [channelId, 'general', workspaceId, req.user.id]
    );

    await query(
      `INSERT INTO channel_members (channel_id, user_id) VALUES ($1, $2)`,
      [channelId, req.user.id]
    );

    const workspace = await getOne('SELECT * FROM workspaces WHERE id = $1', [workspaceId]);
    res.status(201).json({
      id: workspace.id,
      name: workspace.name,
      description: workspace.description,
      ownerId: workspace.owner_id,
      userRole: 'owner',
      memberCount: 0,
      createdAt: workspace.created_at,
    });
  } catch (error) {
    console.error('Create workspace error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// GET /api/workspaces/:workspaceId/channels
router.get('/:workspaceId/channels', async (req, res) => {
  try {
    const { workspaceId } = req.params;

    // Verify access (owner or member)
    const hasAccess = await checkWorkspaceAccess(workspaceId, req.user.id);
    if (!hasAccess) {
      return res.status(404).json({ message: 'Workspace not found' });
    }

    const channels = await getAll(`
      SELECT c.*, 
        (SELECT COUNT(*) FROM messages WHERE channel_id = c.id) as message_count
      FROM channels c
      WHERE c.workspace_id = $1
      ORDER BY c.created_at ASC
    `, [workspaceId]);

    res.json(channels.map(c => ({
      id: c.id,
      name: c.name,
      workspaceId: c.workspace_id,
      type: c.type,
      createdAt: c.created_at,
      messageCount: parseInt(c.message_count),
    })));
  } catch (error) {
    console.error('Get workspace channels error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// ========== WORKSPACE MEMBERS ==========

// Helper: Check if user has access to workspace (owner or member)
async function checkWorkspaceAccess(workspaceId, userId) {
  const workspace = await getOne(
    'SELECT * FROM workspaces WHERE id = $1 AND owner_id = $2',
    [workspaceId, userId]
  );
  if (workspace) return true;

  const member = await getOne(
    'SELECT * FROM workspace_members WHERE workspace_id = $1 AND user_id = $2',
    [workspaceId, userId]
  );
  return !!member;
}

// Helper: Check if user is owner
async function isWorkspaceOwner(workspaceId, userId) {
  const workspace = await getOne(
    'SELECT * FROM workspaces WHERE id = $1 AND owner_id = $2',
    [workspaceId, userId]
  );
  return !!workspace;
}

// GET /api/workspaces/:workspaceId/members - Get workspace members
router.get('/:workspaceId/members', async (req, res) => {
  try {
    const { workspaceId } = req.params;

    const hasAccess = await checkWorkspaceAccess(workspaceId, req.user.id);
    if (!hasAccess) {
      return res.status(403).json({ message: 'Access denied' });
    }

    // Get workspace info including owner
    const workspace = await getOne('SELECT * FROM workspaces WHERE id = $1', [workspaceId]);
    
    // Get owner info
    const owner = await getOne(
      'SELECT id, display_name, email, avatar, status FROM users WHERE id = $1',
      [workspace.owner_id]
    );

    // Get members
    const members = await getAll(`
      SELECT wm.*, u.display_name, u.email, u.avatar, u.status,
             inv.display_name as invited_by_name
      FROM workspace_members wm
      JOIN users u ON wm.user_id = u.id
      LEFT JOIN users inv ON wm.invited_by = inv.id
      WHERE wm.workspace_id = $1
      ORDER BY wm.joined_at ASC
    `, [workspaceId]);

    res.json({
      owner: {
        id: owner.id,
        displayName: owner.display_name,
        email: owner.email,
        avatar: owner.avatar,
        status: owner.status,
        role: 'owner',
      },
      members: members.map(m => ({
        id: m.user_id,
        displayName: m.display_name,
        email: m.email,
        avatar: m.avatar,
        status: m.status,
        role: m.role,
        invitedBy: m.invited_by_name,
        joinedAt: m.joined_at,
      })),
    });
  } catch (error) {
    console.error('Get workspace members error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/workspaces/:workspaceId/members - Invite member by email
router.post('/:workspaceId/members', async (req, res) => {
  try {
    const { workspaceId } = req.params;
    const { email } = req.body;

    // Only owner can invite
    const isOwner = await isWorkspaceOwner(workspaceId, req.user.id);
    if (!isOwner) {
      return res.status(403).json({ message: 'Only workspace owner can invite members' });
    }

    // Find user by email
    const userToInvite = await getOne(
      'SELECT id, display_name, email FROM users WHERE email = $1',
      [email]
    );

    if (!userToInvite) {
      return res.status(404).json({ message: 'User not found with that email' });
    }

    // Check if already a member
    const existing = await getOne(
      'SELECT * FROM workspace_members WHERE workspace_id = $1 AND user_id = $2',
      [workspaceId, userToInvite.id]
    );

    if (existing) {
      return res.status(400).json({ message: 'User is already a member' });
    }

    // Check if user is owner
    const workspace = await getOne('SELECT * FROM workspaces WHERE id = $1', [workspaceId]);
    if (workspace.owner_id === userToInvite.id) {
      return res.status(400).json({ message: 'User is the workspace owner' });
    }

    // Add member
    const memberId = uuidv4();
    await query(
      `INSERT INTO workspace_members (id, workspace_id, user_id, invited_by)
       VALUES ($1, $2, $3, $4)`,
      [memberId, workspaceId, userToInvite.id, req.user.id]
    );

    // Send notification to invited user
    const { createNotification } = require('./notifications');
    const inviter = await getOne('SELECT display_name FROM users WHERE id = $1', [req.user.id]);
    
    await createNotification(
      userToInvite.id,
      'workspace_invite',
      'Workspace Invitation',
      `${inviter.display_name || 'Someone'} added you to workspace "${workspace.name}"`,
      { workspaceId, workspaceName: workspace.name, invitedBy: req.user.id }
    );

    res.status(201).json({
      id: userToInvite.id,
      displayName: userToInvite.display_name,
      email: userToInvite.email,
      role: 'member',
    });
  } catch (error) {
    console.error('Invite member error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// DELETE /api/workspaces/:workspaceId/members/:userId - Remove member
router.delete('/:workspaceId/members/:userId', async (req, res) => {
  try {
    const { workspaceId, userId } = req.params;

    // Owner can remove anyone, members can only leave themselves
    const isOwner = await isWorkspaceOwner(workspaceId, req.user.id);
    
    if (!isOwner && req.user.id !== userId) {
      return res.status(403).json({ message: 'Not authorized' });
    }

    await query(
      'DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2',
      [workspaceId, userId]
    );

    res.json({ message: 'Member removed' });
  } catch (error) {
    console.error('Remove member error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
