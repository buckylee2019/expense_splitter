const Expense = require('../models/Expense');
const Settlement = require('../models/Settlement');
const User = require('../models/User');
const Group = require('../models/Group');
const { safeConvertExpense, safeConvertSettlement } = require('./exchangeRateService');

const resolveGroupTargetCurrency = async (groupId) => {
  if (!groupId) return null;
  try {
    const group = await Group.findById(groupId);
    return group?.targetCurrency || null;
  } catch {
    return null;
  }
};

/**
 * Optimized Balance Calculation Service
 * 
 * This service implements a debt simplification algorithm that minimizes
 * the number of money transfers needed to settle all debts in a group.
 * 
 * Algorithm: 
 * 1. Calculate net balance for each user (what they owe minus what they're owed)
 * 2. Separate users into creditors (positive balance) and debtors (negative balance)
 * 3. Match creditors with debtors to minimize number of transactions
 * 4. Use greedy approach: largest debtor pays largest creditor first
 */

/**
 * Calculate optimized balances that minimize transfer count
 * @param {string} userId - Current user ID
 * @param {string} groupId - Optional group ID to filter by
 * @returns {Object} - Optimized balance data with minimal transfers
 */
const calculateOptimizedBalances = async (userId, groupId = null) => {
  try {
    let netBalances;
    
    if (groupId) {
      // For group-specific calculations, use the existing logic
      netBalances = await calculateNetBalances(userId, groupId);
    } else {
      // For global calculations, aggregate balances from all groups
      console.log('🌍 Calculating global balances by aggregating from all groups...');
      netBalances = await calculateGlobalNetBalances(userId);
    }
    
    // Step 2: Generate optimized transfers
    const optimizedTransfers = optimizeTransfers(netBalances);
    
    // Step 3: Filter transfers relevant to current user
    const userTransfers = optimizedTransfers.filter(transfer => 
      transfer.from === userId || transfer.to === userId
    );
    
    // Step 4: Format for frontend consumption
    const formattedBalances = await formatBalancesForUser(userTransfers, userId);
    
    // Step 5: Calculate summary statistics
    const summary = calculateSummary(formattedBalances);
    
    return {
      balances: formattedBalances,
      summary,
      optimizedTransfers: optimizedTransfers,
      transferCount: optimizedTransfers.length,
      originalTransferCount: Object.keys(netBalances).length * (Object.keys(netBalances).length - 1) / 2
    };
    
  } catch (error) {
    console.error('Error calculating optimized balances:', error);
    throw error;
  }
};

/**
 * Calculate global net balances by aggregating from all groups the user is involved in
 * @param {string} userId - Current user ID
 * @returns {Object} - Aggregated net balances by user and currency
 */
const calculateGlobalNetBalances = async (userId) => {
  // Get all groups the user is involved in
  const allGroups = await Group.findByUserId(userId);
  
  // Initialize global net balances
  const globalNetBalances = {};
  
  // Process each group separately and aggregate the results
  for (const group of allGroups) {
    // Calculate net balances for this specific group
    const groupNetBalances = await calculateNetBalances(userId, group.id, group.targetCurrency || null);
    
    // Aggregate into global balances
    Object.entries(groupNetBalances).forEach(([uid, currencies]) => {
      if (!globalNetBalances[uid]) {
        globalNetBalances[uid] = {};
      }
      
      Object.entries(currencies).forEach(([currency, balance]) => {
        if (!globalNetBalances[uid][currency]) {
          globalNetBalances[uid][currency] = 0;
        }
        globalNetBalances[uid][currency] += balance;
      });
    });
  }
  
  return globalNetBalances;
};

/**
 * Calculate net balance for each user (what they're owed minus what they owe)
 * @param {string} userId - Current user ID
 * @param {string} groupId - Optional group ID
 * @param {string|null|undefined} targetCurrencyOverride - Optional pre-fetched group targetCurrency
 * @returns {Object} - Net balances by user and currency
 */
const calculateNetBalances = async (userId, groupId = null, targetCurrencyOverride = undefined) => {
  // Get expenses based on scope
  let expenses;
  if (groupId) {
    // For group-specific calculations, get all expenses in the group
    expenses = await Expense.findByGroupId(groupId);
  } else {
    // For global calculations, get all expenses involving the current user
    expenses = await Expense.findByUserId(userId);
  }

  const targetCurrency = targetCurrencyOverride !== undefined
    ? targetCurrencyOverride
    : await resolveGroupTargetCurrency(groupId);

  // Get all users involved in these expenses
  const allUserIds = new Set();
  expenses.forEach(expense => {
    if (expense.isMultiplePayers && Array.isArray(expense.paidBy)) {
      expense.paidBy.forEach(payer => {
        if (payer.userId) allUserIds.add(payer.userId);
      });
    } else if (expense.paidBy) {
      allUserIds.add(expense.paidBy);
    }
    expense.splits.forEach(split => {
      allUserIds.add(split.user || split.userId);
    });
  });

  // Initialize net balances: netBalances[userId][currency] = netAmount
  const netBalances = {};
  Array.from(allUserIds).forEach(uid => {
    netBalances[uid] = {};
  });

  // Calculate net balances from expenses
  for (const expense of expenses) {
    const conversion = targetCurrency ? await safeConvertExpense(expense, targetCurrency) : null;
    const currency = conversion ? conversion.targetCurrency : (expense.currency || 'TWD');
    const amount = conversion ? conversion.amount : expense.amount;
    const paidBy = conversion ? conversion.paidBy : expense.paidBy;
    const splits = conversion ? conversion.splits : expense.splits;
    
    // Initialize currency for all users if not exists
    Array.from(allUserIds).forEach(uid => {
      if (!netBalances[uid][currency]) {
        netBalances[uid][currency] = 0;
      }
    });
    
    // Payers get credited for what they paid
    if (expense.isMultiplePayers && Array.isArray(paidBy)) {
      paidBy.forEach(payer => {
        if (payer.userId && netBalances[payer.userId]) {
          netBalances[payer.userId][currency] += Number(payer.amount) || 0;
        }
      });
    } else if (paidBy && netBalances[paidBy]) {
      netBalances[paidBy][currency] += amount;
    }
    
    // Each person in splits gets debited for their share
    splits.forEach(split => {
      const splitUserId = split.user || split.userId;
      if (splitUserId && netBalances[splitUserId]) {
        netBalances[splitUserId][currency] -= split.amount;
      }
    });
  }

  // Apply settlements to adjust net balances
  let settlements;
  if (groupId) {
    settlements = await Settlement.findByGroupId(groupId);
  } else {
    // For global view, get all settlements involving the current user
    settlements = await Settlement.findByUserId(userId);
  }

  for (const settlement of settlements) {
    const conversion = targetCurrency ? await safeConvertSettlement(settlement, targetCurrency) : null;
    const currency = conversion ? conversion.targetCurrency : (settlement.currency || 'TWD');
    const amount = conversion ? conversion.amount : settlement.amount;
    const fromUser = settlement.from;
    const toUser = settlement.to;
    
    // Initialize currency if not exists
    if (!netBalances[fromUser]) netBalances[fromUser] = {};
    if (!netBalances[toUser]) netBalances[toUser] = {};
    if (!netBalances[fromUser][currency]) netBalances[fromUser][currency] = 0;
    if (!netBalances[toUser][currency]) netBalances[toUser][currency] = 0;
    
    // Settlement: fromUser paid toUser
    netBalances[fromUser][currency] += amount; // fromUser owes less (net balance improves)
    netBalances[toUser][currency] -= amount;   // toUser is owed less (net balance decreases)
  }

  return netBalances;
};

/**
 * Optimize transfers to minimize transaction count using debt settlement algorithm
 * @param {Object} netBalances - Net balances by user and currency
 * @returns {Array} - Optimized list of transfers
 */
const optimizeTransfers = (netBalances) => {
  const transfers = [];
  
  // Process each currency separately
  const currencies = new Set();
  Object.values(netBalances).forEach(userBalances => {
    Object.keys(userBalances).forEach(currency => currencies.add(currency));
  });
  
  currencies.forEach(currency => {
    const currencyTransfers = optimizeTransfersForCurrency(netBalances, currency);
    transfers.push(...currencyTransfers);
  });
  
  return transfers;
};

/**
 * Optimize transfers for a specific currency
 * @param {Object} netBalances - Net balances by user and currency
 * @param {string} currency - Currency to optimize
 * @returns {Array} - Optimized transfers for this currency
 */
const optimizeTransfersForCurrency = (netBalances, currency) => {
  // Extract balances for this currency and filter out zero balances
  const balances = [];
  Object.entries(netBalances).forEach(([userId, userBalances]) => {
    const balance = userBalances[currency] || 0;
    if (Math.abs(balance) > 0.01) { // Ignore tiny amounts
      balances.push({ userId, balance });
    }
  });
  
  // Separate creditors (positive balance) and debtors (negative balance)
  const creditors = balances.filter(b => b.balance > 0).sort((a, b) => b.balance - a.balance);
  const debtors = balances.filter(b => b.balance < 0).sort((a, b) => a.balance - b.balance);
  
  const transfers = [];
  let creditorIndex = 0;
  let debtorIndex = 0;
  
  // Greedy algorithm: match largest creditor with largest debtor
  while (creditorIndex < creditors.length && debtorIndex < debtors.length) {
    const creditor = creditors[creditorIndex];
    const debtor = debtors[debtorIndex];
    
    // Calculate transfer amount (minimum of what creditor is owed and what debtor owes)
    const transferAmount = Math.min(creditor.balance, Math.abs(debtor.balance));
    
    if (transferAmount > 0.01) { // Only create transfer if amount is significant
      transfers.push({
        from: debtor.userId,
        to: creditor.userId,
        amount: Math.round(transferAmount * 100) / 100, // Round to 2 decimal places
        currency: currency
      });
    }
    
    // Update balances
    creditor.balance -= transferAmount;
    debtor.balance += transferAmount;
    
    // Move to next creditor/debtor if current one is settled
    if (creditor.balance < 0.01) creditorIndex++;
    if (Math.abs(debtor.balance) < 0.01) debtorIndex++;
  }
  
  return transfers;
};

/**
 * Format optimized transfers for frontend display
 * @param {Array} transfers - Optimized transfers
 * @param {string} userId - Current user ID
 * @returns {Array} - Formatted balances for display
 */
const formatBalancesForUser = async (transfers, userId) => {
  const formattedBalances = [];
  const users = await User.findByIds(transfers.flatMap(t => [t.from, t.to]));

  for (const transfer of transfers) {
    let otherUserId, type, amount;
    
    if (transfer.from === userId) {
      // Current user owes money
      otherUserId = transfer.to;
      type = 'you_owe';
      amount = transfer.amount;
    } else {
      // Current user is owed money
      otherUserId = transfer.from;
      type = 'owes_you';
      amount = transfer.amount;
    }
    
    // Get user details
    const user = users.get(otherUserId);
    if (user) {
      formattedBalances.push({
        user: user.toJSON(),
        amount: amount,
        currency: transfer.currency,
        type: type,
        optimized: true // Flag to indicate this is an optimized balance
      });
    }
  }
  
  return formattedBalances;
};

/**
 * Calculate summary statistics
 * @param {Array} balances - Formatted balances
 * @returns {Object} - Summary statistics
 */
const calculateSummary = (balances) => {
  const totalOwed = balances
    .filter(b => b.type === 'owes_you')
    .reduce((sum, b) => sum + b.amount, 0);
    
  const totalOwing = balances
    .filter(b => b.type === 'you_owe')
    .reduce((sum, b) => sum + b.amount, 0);
  
  return {
    totalOwed: Math.round(totalOwed * 100) / 100,
    totalOwing: Math.round(totalOwing * 100) / 100,
    netBalance: Math.round((totalOwed - totalOwing) * 100) / 100
  };
};

/**
 * Get group-wide optimized transfers (for admin/overview purposes)
 * @param {string} groupId - Group ID
 * @returns {Object} - Complete optimization data for the group
 */
const getGroupOptimizedTransfers = async (groupId) => {
  try {
    // Get all expenses in the group and targetCurrency
    const [expenses, targetCurrency] = await Promise.all([
      Expense.findByGroupId(groupId),
      resolveGroupTargetCurrency(groupId)
    ]);
    
    // Get all users in the group
    const allUserIds = new Set();
    expenses.forEach(expense => {
      if (expense.isMultiplePayers && Array.isArray(expense.paidBy)) {
        expense.paidBy.forEach(payer => {
          if (payer.userId) allUserIds.add(payer.userId);
        });
      } else if (expense.paidBy) {
        allUserIds.add(expense.paidBy);
      }
      expense.splits.forEach(split => {
        allUserIds.add(split.user || split.userId);
      });
    });
    
    // Calculate net balances for the entire group
    const netBalances = {};
    Array.from(allUserIds).forEach(uid => {
      netBalances[uid] = {};
    });
    
    // Process expenses
    for (const expense of expenses) {
      const conversion = targetCurrency ? await safeConvertExpense(expense, targetCurrency) : null;
      const currency = conversion ? conversion.targetCurrency : (expense.currency || 'TWD');
      const amount = conversion ? conversion.amount : expense.amount;
      const paidBy = conversion ? conversion.paidBy : expense.paidBy;
      const splits = conversion ? conversion.splits : expense.splits;
      
      Array.from(allUserIds).forEach(uid => {
        if (!netBalances[uid][currency]) {
          netBalances[uid][currency] = 0;
        }
      });
      
      if (expense.isMultiplePayers && Array.isArray(paidBy)) {
        paidBy.forEach(payer => {
          if (payer.userId && netBalances[payer.userId]) {
            netBalances[payer.userId][currency] += Number(payer.amount) || 0;
          }
        });
      } else if (paidBy && netBalances[paidBy]) {
        netBalances[paidBy][currency] += amount;
      }
      
      splits.forEach(split => {
        const splitUserId = split.user || split.userId;
        if (splitUserId && netBalances[splitUserId]) {
          netBalances[splitUserId][currency] -= split.amount;
        }
      });
    }
    
    // Apply settlements to net balances
    const settlements = await Settlement.findByGroupId(groupId);
    for (const settlement of settlements) {
      const conversion = targetCurrency ? await safeConvertSettlement(settlement, targetCurrency) : null;
      const currency = conversion ? conversion.targetCurrency : (settlement.currency || 'TWD');
      const amount = conversion ? conversion.amount : settlement.amount;
      const fromUser = settlement.from;
      const toUser = settlement.to;
      
      if (!netBalances[fromUser]) netBalances[fromUser] = {};
      if (!netBalances[toUser]) netBalances[toUser] = {};
      if (!netBalances[fromUser][currency]) netBalances[fromUser][currency] = 0;
      if (!netBalances[toUser][currency]) netBalances[toUser][currency] = 0;
      
      // When fromUser pays toUser:
      // - fromUser's debt decreases (net balance increases)
      // - toUser's credit decreases (net balance decreases)
      netBalances[fromUser][currency] += amount;
      netBalances[toUser][currency] -= amount;
    }
    
    // Generate optimized transfers from adjusted net balances
    const optimizedTransfers = optimizeTransfers(netBalances);
    
    console.log('[DEBUG] Net balances after settlements:', JSON.stringify(netBalances, null, 2));
    console.log('[DEBUG] Optimized transfers:', JSON.stringify(optimizedTransfers, null, 2));
    
    // Populate user names for transfers
    const transfersWithNames = [];
    let users = new Map();
    try {
      users = await User.findByIds(optimizedTransfers.flatMap(t => [t.from, t.to]));
    } catch (error) {
      console.error('Error fetching user details for transfers:', error);
    }
    for (const transfer of optimizedTransfers) {
      try {
        const fromUser = users.get(transfer.from);
        const toUser = users.get(transfer.to);
        
        transfersWithNames.push({
          ...transfer,
          fromName: fromUser ? fromUser.name : 'Unknown User',
          fromEmail: fromUser ? fromUser.email : 'Unknown Email',
          toName: toUser ? toUser.name : 'Unknown User',
          toEmail: toUser ? toUser.email : 'Unknown Email'
        });
      } catch (error) {
        console.error('Error fetching user details for transfer:', error);
        transfersWithNames.push({
          ...transfer,
          fromName: 'Unknown User',
          fromEmail: 'Unknown Email',
          toName: 'Unknown User',
          toEmail: 'Unknown Email'
        });
      }
    }
    
    // Calculate statistics
    const totalTransferAmount = optimizedTransfers.reduce((sum, t) => sum + t.amount, 0);
    const originalTransferCount = Math.max(0, allUserIds.size * (allUserIds.size - 1) / 2);
    
    return {
      optimizedTransfers: transfersWithNames,
      transferCount: optimizedTransfers.length,
      originalTransferCount,
      totalTransferAmount: Math.round(totalTransferAmount * 100) / 100,
      savingsPercentage: originalTransferCount > 0 
        ? Math.round((1 - optimizedTransfers.length / originalTransferCount) * 100)
        : 0
    };
    
  } catch (error) {
    console.error('Error calculating group optimized transfers:', error);
    throw error;
  }
};

/**
 * Calculate optimized balances for a specific group (user-specific view)
 * @param {string} userId - Current user ID
 * @param {string} groupId - Group ID to filter by
 * @returns {Object} - Optimized balance data with minimal transfers for this user
 */
const calculateOptimizedGroupBalances = async (userId, groupId) => {
  try {
    // Get group-wide optimization first
    const groupOptimization = await getGroupOptimizedTransfers(groupId);
    
    // Filter transfers relevant to current user
    const userTransfers = groupOptimization.optimizedTransfers.filter(transfer => 
      transfer.from === userId || transfer.to === userId
    );
    
    // Format for frontend consumption
    const formattedBalances = await formatBalancesForUser(userTransfers, userId);
    
    // Calculate summary statistics
    const summary = calculateSummary(formattedBalances);
    
    return {
      balances: formattedBalances,
      summary,
      optimizedTransfers: userTransfers,
      transferCount: userTransfers.length,
      originalTransferCount: groupOptimization.originalTransferCount,
      groupTransferCount: groupOptimization.transferCount,
      groupSavingsPercentage: groupOptimization.savingsPercentage
    };
    
  } catch (error) {
    console.error('Error calculating optimized group balances:', error);
    throw error;
  }
};

module.exports = { 
  calculateOptimizedBalances,
  calculateOptimizedGroupBalances,
  getGroupOptimizedTransfers,
  calculateNetBalances,
  optimizeTransfers
};
