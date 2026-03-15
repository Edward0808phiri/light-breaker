/**
 * Opqit Backend Server
 * 
 * Express API server for the Learner desktop app.
 * Provides authentication, chat, notes, tasks, and user management.
 */

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const http = require('http');
const { WebSocketServer } = require('ws');

// Import routes
const authRoutes = require('./routes/auth');
const chatRoutes = require('./routes/chat');
const notesRoutes = require('./routes/notes');
const tasksRoutes = require('./routes/tasks');
const groupTasksRoutes = require('./routes/group-tasks');
const userRoutes = require('./routes/user');
const workspaceRoutes = require('./routes/workspace');
const integrationRoutes = require('./routes/integrations');
const friendsRoutes = require('./routes/friends');
const notificationsRoutes = require('./routes/notifications');

// Initialize database
const database = require('./database/db');

const app = express();
const server = http.createServer(app);

// WebSocket server for real-time chat and calls
const wss = new WebSocketServer({ server, path: '/ws' });

// Store connected clients
const clients = new Map();

wss.on('connection', (ws, req) => {
  const userId = req.url.split('?userId=')[1];
  if (userId) {
    clients.set(userId, ws);
    console.log(`WebSocket connected: ${userId}`);
  }

  ws.on('message', (message) => {
    try {
      const data = JSON.parse(message);
      
      // Chat messages - broadcast to all
      if (data.type === 'message' && data.channelId) {
        clients.forEach((client, id) => {
          if (client.readyState === 1) {
            client.send(JSON.stringify(data));
          }
        });
      }
      
      // Call signaling - send to specific user
      if (data.type === 'call_offer' && data.to) {
        const targetClient = clients.get(data.to);
        if (targetClient && targetClient.readyState === 1) {
          targetClient.send(JSON.stringify({
            type: 'call_offer',
            from: userId,
            fromName: data.fromName,
            signal: data.signal,
            callType: data.callType, // 'audio' or 'video'
          }));
        } else {
          // User offline - notify caller
          ws.send(JSON.stringify({
            type: 'call_unavailable',
            to: data.to,
          }));
        }
      }
      
      if (data.type === 'call_answer' && data.to) {
        const targetClient = clients.get(data.to);
        if (targetClient && targetClient.readyState === 1) {
          targetClient.send(JSON.stringify({
            type: 'call_answer',
            from: userId,
            signal: data.signal,
          }));
        }
      }
      
      if (data.type === 'call_ice_candidate' && data.to) {
        const targetClient = clients.get(data.to);
        if (targetClient && targetClient.readyState === 1) {
          targetClient.send(JSON.stringify({
            type: 'call_ice_candidate',
            from: userId,
            candidate: data.candidate,
          }));
        }
      }
      
      if (data.type === 'call_end' && data.to) {
        const targetClient = clients.get(data.to);
        if (targetClient && targetClient.readyState === 1) {
          targetClient.send(JSON.stringify({
            type: 'call_end',
            from: userId,
          }));
        }
      }
      
      if (data.type === 'call_reject' && data.to) {
        const targetClient = clients.get(data.to);
        if (targetClient && targetClient.readyState === 1) {
          targetClient.send(JSON.stringify({
            type: 'call_rejected',
            from: userId,
          }));
        }
      }
      
    } catch (e) {
      console.error('WebSocket message error:', e);
    }
  });

  ws.on('close', () => {
    clients.delete(userId);
    console.log(`WebSocket disconnected: ${userId}`);
  });
});

// Make WebSocket broadcast available to routes
app.set('wss', wss);
app.set('wsClients', clients);

// Middleware
app.use(cors({
  origin: ['http://localhost:3000', 'http://localhost:3001', 'http://192.168.8.102:3001', 'http://192.168.8.102:3000'],
  credentials: true,
}));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Static files for uploads
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/notes', notesRoutes);
app.use('/api/tasks', tasksRoutes);
app.use('/api/group-tasks', groupTasksRoutes);
app.use('/api/user', userRoutes);
app.use('/api/workspaces', workspaceRoutes);
app.use('/api/integrations', integrationRoutes);
app.use('/api/friends', friendsRoutes);
app.use('/api/notifications', notificationsRoutes);

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Error handling middleware
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(err.status || 500).json({
    message: err.message || 'Internal server error',
    ...(process.env.NODE_ENV === 'development' && { stack: err.stack }),
  });
});

// 404 handler
app.use((req, res) => {
  res.status(404).json({ message: 'Not found' });
});

const PORT = process.env.PORT || 4000;
const HOST = '0.0.0.0';

// Start server after database is initialized
async function start() {
  await database.initialize();
  
  server.listen(PORT, HOST, () => {
    console.log(`🚀 Opqit Server running on http://${HOST}:${PORT}`);
    console.log(`📡 WebSocket available at ws://${HOST}:${PORT}/ws`);
  });
}

start().catch(console.error);
