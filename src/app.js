const express = require('express');
const cors = require('cors');
require('dotenv').config();

const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const groupRoutes = require('./routes/groups');
const expenseRoutes = require('./routes/expenses');
const settlementRoutes = require('./routes/settlements');
const balanceRoutes = require('./routes/balances');
const reportRoutes = require('./routes/reports');
const receiptRoutes = require('./routes/receipts');
const exchangeRateRoutes = require('./routes/exchangeRates');

const app = express();

// Middleware
app.use(cors({
  origin: true,
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));
// Mount receipt routes before the global 10MB parser so POST /api/receipts/scan can
// authenticate and rate-limit before applying its own 25MB JSON limit.
app.use('/api/receipts', receiptRoutes);

// Increase body parser limits for photo uploads (10MB limit)
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/groups', groupRoutes);
app.use('/api/expenses', expenseRoutes);
app.use('/api/settlements', settlementRoutes);
app.use('/api/balances', balanceRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/exchange-rates', exchangeRateRoutes);

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({ status: 'OK', timestamp: new Date().toISOString() });
});

// Error handling middleware
app.use((err, req, res, next) => {
  if (err.type === 'entity.too.large' || err.status === 413) {
    const isReceiptRoute = typeof req.originalUrl === 'string' && req.originalUrl.startsWith('/api/receipts');
    return res.status(413).json({
      error: isReceiptRoute
        ? 'Uploaded receipt images are too large. Try fewer or smaller photos.'
        : 'Request payload is too large.'
    });
  }
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid request payload' });
  }
  console.error(err.stack);
  res.status(500).json({ 
    error: 'Something went wrong!',
    message: process.env.NODE_ENV === 'development' ? err.message : 'Internal server error'
  });
});

// 404 handler
app.use('*', (req, res) => {
  res.status(404).json({ error: 'Route not found' });
});

const PORT = process.env.PORT || 3000;

// Start server
const startServer = async () => {
  app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
    console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);
    console.log(`GCP Project: ${process.env.GCP_PROJECT_ID || 'not set'}`);
  });
};

if (require.main === module) {
  startServer();
}

module.exports = app;
