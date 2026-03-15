/**
 * Integration Routes - PostgreSQL
 */

const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { query, getOne, getAll } = require('../database/db');
const { authenticate } = require('../middleware/auth');

const router = express.Router();

// All routes require authentication
router.use(authenticate);

// POST /api/integrations/github/connect
router.post('/github/connect', async (req, res) => {
  try {
    const { code } = req.body;

    const integrationId = uuidv4();

    // Remove existing GitHub integration
    await query(
      'DELETE FROM integrations WHERE user_id = $1 AND provider = $2',
      [req.user.id, 'github']
    );

    await query(
      `INSERT INTO integrations (id, user_id, provider, access_token, data)
       VALUES ($1, $2, $3, $4, $5)`,
      [integrationId, req.user.id, 'github', code, JSON.stringify({ connected: true })]
    );

    res.json({ 
      message: 'GitHub connected successfully',
      connected: true,
    });
  } catch (error) {
    console.error('Connect GitHub error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// GET /api/integrations/github/notifications
router.get('/github/notifications', async (req, res) => {
  try {
    const integration = await getOne(
      `SELECT * FROM integrations WHERE user_id = $1 AND provider = $2`,
      [req.user.id, 'github']
    );

    if (!integration) {
      return res.status(404).json({ message: 'GitHub not connected' });
    }

    // In production, fetch from GitHub API
    res.json({
      notifications: [
        {
          id: '1',
          type: 'PullRequest',
          title: 'Update dependencies',
          repo: 'user/repo',
          url: 'https://github.com/user/repo/pull/1',
          createdAt: new Date().toISOString(),
        },
        {
          id: '2',
          type: 'Issue',
          title: 'Bug report: Login issues',
          repo: 'user/repo',
          url: 'https://github.com/user/repo/issues/2',
          createdAt: new Date().toISOString(),
        },
      ],
    });
  } catch (error) {
    console.error('Get GitHub notifications error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/integrations/gitlab/connect
router.post('/gitlab/connect', async (req, res) => {
  try {
    const { code } = req.body;

    const integrationId = uuidv4();

    // Remove existing GitLab integration
    await query(
      'DELETE FROM integrations WHERE user_id = $1 AND provider = $2',
      [req.user.id, 'gitlab']
    );

    await query(
      `INSERT INTO integrations (id, user_id, provider, access_token, data)
       VALUES ($1, $2, $3, $4, $5)`,
      [integrationId, req.user.id, 'gitlab', code, JSON.stringify({ connected: true })]
    );

    res.json({ 
      message: 'GitLab connected successfully',
      connected: true,
    });
  } catch (error) {
    console.error('Connect GitLab error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// GET /api/integrations/status
router.get('/status', async (req, res) => {
  try {
    const integrations = await getAll(
      `SELECT provider, created_at FROM integrations WHERE user_id = $1`,
      [req.user.id]
    );

    const status = {
      github: false,
      gitlab: false,
    };

    integrations.forEach(i => {
      status[i.provider] = true;
    });

    res.json(status);
  } catch (error) {
    console.error('Get integrations status error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// DELETE /api/integrations/:provider
router.delete('/:provider', async (req, res) => {
  try {
    const { provider } = req.params;

    await query(
      'DELETE FROM integrations WHERE user_id = $1 AND provider = $2',
      [req.user.id, provider]
    );

    res.json({ message: `${provider} disconnected` });
  } catch (error) {
    console.error('Disconnect integration error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
