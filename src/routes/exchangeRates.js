const express = require('express');
const { authMiddleware } = require('../utils/auth');
const { getExchangeRate } = require('../services/exchangeRateService');

const router = express.Router();

// GET /api/exchange-rates?from=HUF&to=TWD&date=2026-12-20
router.get('/', authMiddleware, async (req, res) => {
  try {
    const { from, to, date } = req.query;
    if (!from || !to) {
      return res.status(400).json({ error: 'Query parameters "from" and "to" are required' });
    }

    const result = await getExchangeRate(from, to, date);
    res.json(result);
  } catch (error) {
    const isValidation = /Invalid currency|required/i.test(error.message);
    res.status(isValidation ? 400 : 502).json({ error: error.message });
  }
});

module.exports = router;
