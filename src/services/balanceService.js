const Expense = require('../models/Expense');
const Settlement = require('../models/Settlement');
const User = require('../models/User');
const Group = require('../models/Group');
const { safeConvertExpense, safeConvertSettlement } = require('./exchangeRateService');

const getTargetCurrencyLookup = async (groupId, groupIds) => {
  const map = new Map();
  const ids = new Set(groupIds.filter(Boolean));
  if (groupId) ids.add(groupId);
  await Promise.all(
    Array.from(ids).map(async (id) => {
      try {
        const group = await Group.findById(id);
        map.set(id, group?.targetCurrency || null);
      } catch {
        map.set(id, null);
      }
    })
  );
  return map;
};

// Calculate balances between users, separated by currency
const calculateBalances = async (userId, groupId = null) => {
  try {
    // Get all expenses where the user is involved (either as payer or in splits),
    // scoped to the group when one is given
    const filteredExpenses = groupId
      ? await Expense.findByUserIdInGroup(userId, groupId)
      : await Expense.findByUserId(userId);

    // Apply settlements to adjust balances, considering currency
    const settlements = await Settlement.findByUserId(userId);
    const filteredSettlements = groupId
      ? settlements.filter(settlement => settlement.group === groupId)
      : settlements;

    const targetCurrencies = await getTargetCurrencyLookup(groupId, [
      ...filteredExpenses.map(e => e.group),
      ...filteredSettlements.map(s => s.group)
    ]);

    // Use nested object: balances[userId][currency] = amount
    const balances = {};

    // Calculate what user owes and is owed based on expenses, separated by currency
    for (const rawExpense of filteredExpenses) {
      const targetCurrency = rawExpense.group ? targetCurrencies.get(rawExpense.group) : null;
      const conversion = targetCurrency ? await safeConvertExpense(rawExpense, targetCurrency) : null;
      const currency = conversion ? conversion.targetCurrency : (rawExpense.currency || 'TWD');
      const totalAmount = conversion ? conversion.amount : rawExpense.amount;
      const paidBy = conversion ? conversion.paidBy : rawExpense.paidBy;
      const splits = conversion ? conversion.splits : rawExpense.splits;

      if (!totalAmount) continue;
      
      // Find the user's split in this expense (handle both 'user' and 'userId' fields)
      const userSplit = splits.find(split => 
        split.user === userId || split.userId === userId
      );
      const userOwes = userSplit ? userSplit.amount : 0;
      
      // Calculate how much the current user paid for this expense
      let userPaidAmount = 0;
      
      if (rawExpense.isMultiplePayers && Array.isArray(paidBy)) {
        // Multiple payers - find user's payment
        const userPayment = paidBy.find(payer => payer.userId === userId);
        if (userPayment) {
          userPaidAmount = userPayment.amount;
        }
      } else {
        // Single payer - user paid full amount if they are the payer
        if (paidBy === userId) {
          userPaidAmount = totalAmount;
        }
      }
      
      // For each split, calculate the balance between current user and other users
      splits.forEach(split => {
        const otherUserId = split.user || split.userId;
        if (otherUserId !== userId) {
          // Calculate how much the other user paid
          let otherUserPaidAmount = 0;
          
          if (rawExpense.isMultiplePayers && Array.isArray(paidBy)) {
            const otherUserPayment = paidBy.find(payer => payer.userId === otherUserId);
            if (otherUserPayment) {
              otherUserPaidAmount = otherUserPayment.amount;
            }
          } else {
            if (paidBy === otherUserId) {
              otherUserPaidAmount = totalAmount;
            }
          }
          
          const otherUserOwes = split.amount;
          
          // Initialize balance tracking
          if (!balances[otherUserId]) {
            balances[otherUserId] = {};
          }
          if (!balances[otherUserId][currency]) {
            balances[otherUserId][currency] = 0;
          }
          
          // Simple direct calculation:
          // If current user paid more than they owe, others owe them the difference
          // If current user paid less than they owe, they owe others the difference
          
          if (userPaidAmount > 0) {
            // Current user paid something, so others owe them proportionally
            const userPaidProportion = userPaidAmount / totalAmount;
            const otherUserShouldPayToCurrentUser = otherUserOwes * userPaidProportion;
            balances[otherUserId][currency] += otherUserShouldPayToCurrentUser;
          }
          
          if (otherUserPaidAmount > 0) {
            // Other user paid something, so current user owes them proportionally
            const otherUserPaidProportion = otherUserPaidAmount / totalAmount;
            const currentUserShouldPayToOtherUser = userOwes * otherUserPaidProportion;
            balances[otherUserId][currency] -= currentUserShouldPayToOtherUser;
          }
        }
      });
    }

    for (const settlement of filteredSettlements) {
      const fromUser = settlement.from;
      const toUser = settlement.to;
      const targetCurrency = settlement.group ? targetCurrencies.get(settlement.group) : null;
      const conversion = targetCurrency ? await safeConvertSettlement(settlement, targetCurrency) : null;
      const currency = conversion ? conversion.targetCurrency : (settlement.currency || 'TWD');
      const amount = conversion ? conversion.amount : settlement.amount;
      
      if (fromUser === userId) {
        // Current user paid someone else - this REDUCES what user owes to that person
        if (!balances[toUser]) {
          balances[toUser] = {};
        }
        if (!balances[toUser][currency]) {
          balances[toUser][currency] = 0;
        }
        balances[toUser][currency] -= amount; // SUBTRACT because user paid
      } else if (toUser === userId) {
        // Someone else paid the current user - this REDUCES what that person owes to user
        if (!balances[fromUser]) {
          balances[fromUser] = {};
        }
        if (!balances[fromUser][currency]) {
          balances[fromUser][currency] = 0;
        }
        balances[fromUser][currency] += amount; // ADD because they paid user
      }
    }

    // Get user details and format response, separated by currency
    const result = [];
    const users = await User.findByIds(Object.keys(balances));
    for (const [userId, currencyBalances] of Object.entries(balances)) {
      for (const [currency, balance] of Object.entries(currencyBalances)) {
        if (Math.abs(balance) > 0.01) {
          const user = users.get(userId);
          if (user) {
            result.push({
              user: user.toJSON(),
              amount: Math.abs(balance),
              currency: currency,
              type: balance > 0 ? 'owes_you' : 'you_owe'
            });
          }
        }
      }
    }

    return result;
  } catch (error) {
    console.error('Error calculating balances:', error);
    throw error;
  }
};

module.exports = { calculateBalances };
