const express = require('express');
const router = express.Router();
const Expense = require('../models/Expense');
const Settlement = require('../models/Settlement');
const User = require('../models/User');
const Group = require('../models/Group');
const { authMiddleware } = require('../utils/auth');
const { safeConvertExpense } = require('../services/exchangeRateService');

// Get monthly expense report
router.get('/monthly/:year/:month', authMiddleware, async (req, res) => {
  try {
    const { year, month } = req.params;
    const { groupId, scope } = req.query;
    const userId = req.user.id;
    
    // Create date range for the month
    const startDate = new Date(year, month - 1, 1);
    const endDate = new Date(year, month, 0, 23, 59, 59, 999);
    
    console.log(`Fetching monthly report for user ${userId}, ${year}/${month}${groupId ? `, group=${groupId}, scope=${scope || 'user'}` : ''}`);
    console.log(`Date range: ${startDate.toISOString()} to ${endDate.toISOString()}`);

    let targetGroup = null;
    let allExpenses;
    if (groupId) {
      targetGroup = await Group.findByUserIdAndGroupId(userId, groupId);
      if (!targetGroup) {
        return res.status(404).json({ error: 'Group not found' });
      }
      allExpenses = scope === 'group'
        ? await Expense.findByGroupId(groupId)
        : await Expense.findByUserIdInGroup(userId, groupId);
    } else {
      // Get all expenses for the user in the specified month
      allExpenses = await Expense.findByUserId(userId);
    }
    
    // Filter expenses by date
    const monthlyExpenses = allExpenses.filter(expense => {
      const expenseDate = new Date(expense.date);
      return expenseDate >= startDate && expenseDate <= endDate;
    });
    
    console.log(`Found ${monthlyExpenses.length} expenses for the month`);

    const groupCache = new Map();
    if (targetGroup) {
      groupCache.set(targetGroup.id, targetGroup);
    }
    const userCache = new Map();
    const getCachedGroup = async (id) => {
      if (!id) return null;
      if (groupCache.has(id)) return groupCache.get(id);
      const g = await Group.findById(id);
      groupCache.set(id, g || null);
      return g || null;
    };
    const getCachedUser = async (id) => {
      if (!id) return null;
      if (userCache.has(id)) return userCache.get(id);
      const u = await User.findById(id);
      userCache.set(id, u || null);
      return u || null;
    };
    
    // Get user details for each expense
    const expensesWithDetails = await Promise.all(
      monthlyExpenses.map(async (expense) => {
        try {
          // Get group details if expense has a group
          let groupName = '';
          let groupTargetCurrency = null;
          if (expense.group) {
            const group = await getCachedGroup(expense.group);
            groupName = group ? group.name : '';
            groupTargetCurrency = group?.targetCurrency || null;
          }

          const conversion = groupTargetCurrency
            ? await safeConvertExpense(expense, groupTargetCurrency)
            : null;
          const effectiveCurrency = conversion ? conversion.targetCurrency : (expense.currency || 'TWD');
          const effectiveAmount = conversion ? conversion.amount : expense.amount;
          const effectivePaidBy = conversion ? conversion.paidBy : expense.paidBy;
          const effectiveSplits = conversion ? conversion.splits : expense.splits;
          
          // Get payer details
          let payerName = '';
          let userPaidAmount = 0;
          if (expense.isMultiplePayers && Array.isArray(effectivePaidBy)) {
            payerName = `${effectivePaidBy.length} people`;
            const userPayer = effectivePaidBy.find(p => p.userId === userId);
            userPaidAmount = userPayer ? (Number(userPayer.amount) || 0) : 0;
          } else if (effectivePaidBy) {
            const payer = await getCachedUser(effectivePaidBy);
            payerName = payer ? (payer.name || payer.email) : '';
            if (effectivePaidBy === userId) {
              userPaidAmount = effectiveAmount;
            }
          }
          
          // Find user's split amount
          const userSplit = effectiveSplits.find(split => 
            (split.user === userId || split.userId === userId)
          );
          const userAmount = userSplit ? userSplit.amount : 0;
          
          // Enhance splits with user names for matrix view
          const enhancedSplits = await Promise.all(
            effectiveSplits.map(async (split) => {
              const splitUserId = split.user || split.userId;
              if (splitUserId) {
                const user = await getCachedUser(splitUserId);
                return {
                  ...split,
                  userName: user ? (user.name || user.email) : 'Unknown User'
                };
              }
              return split;
            })
          );
          
          return {
            ...expense,
            originalCurrency: expense.currency || 'TWD',
            originalAmount: expense.amount,
            currency: effectiveCurrency,
            amount: effectiveAmount,
            conversion: conversion || null,
            splits: enhancedSplits,
            groupName,
            payerName,
            userAmount,
            userPaidAmount,
            isPaidByUser: userPaidAmount > 0
          };
        } catch (error) {
          console.error('Error processing expense:', error);
          return {
            ...expense,
            groupName: '',
            payerName: '',
            userAmount: 0,
            isPaidByUser: false
          };
        }
      })
    );
    
    // Calculate summary statistics based on user's split amounts. Amounts in
    // different currencies are kept per currency (unless converted into their
    // group's configured targetCurrency above).
    //   byCurrency: { TWD: { count, totalAmount, totalPaid, totalOwed } }
    //   byCategory: { '飲食-午餐': { TWD: 120, JPY: 1500 } }
    const summary = {
      totalExpenses: expensesWithDetails.length,
      byCategory: {},
      byCurrency: {}
    };

    expensesWithDetails.forEach(expense => {
      const category = expense.category || '其他';
      const currency = expense.currency || 'TWD';
      const amount = expense.userAmount; // Always use user's split amount

      if (!summary.byCurrency[currency]) {
        summary.byCurrency[currency] = { count: 0, totalAmount: 0, totalPaid: 0, totalOwed: 0 };
      }
      const totals = summary.byCurrency[currency];
      totals.count += 1;
      totals.totalAmount += amount; // User's share
      if (expense.isPaidByUser) {
        totals.totalPaid += expense.userPaidAmount !== undefined ? expense.userPaidAmount : expense.amount; // What user paid
      }

      if (amount > 0) {
        if (!summary.byCategory[category]) {
          summary.byCategory[category] = {};
        }
        summary.byCategory[category][currency] = (summary.byCategory[category][currency] || 0) + amount;
      }
    });

    // Net amount owed: AMOUNT PAID - TOTAL AMOUNT
    // Positive = user is owed money, Negative = user owes money
    Object.values(summary.byCurrency).forEach(totals => {
      totals.totalOwed = totals.totalPaid - totals.totalAmount;
    });
    
    res.json({
      year: parseInt(year),
      month: parseInt(month),
      groupId: targetGroup ? targetGroup.id : null,
      groupName: targetGroup ? targetGroup.name : null,
      expenses: expensesWithDetails,
      summary
    });
    
  } catch (error) {
    console.error('Error fetching monthly report:', error);
    res.status(500).json({ error: 'Failed to fetch monthly report' });
  }
});

// Export monthly expenses as CSV
router.get('/export/:year/:month', authMiddleware, async (req, res) => {
  try {
    const { year, month } = req.params;
    const userId = req.user.id;
    
    // Get current user details
    const currentUser = await User.findById(userId);
    const userName = currentUser ? (currentUser.name || currentUser.email) : 'User';
    
    // Create date range for the month
    const startDate = new Date(year, month - 1, 1);
    const endDate = new Date(year, month, 0, 23, 59, 59, 999);
    
    // Get all expenses for the user in the specified month (include all expenses user is involved in)
    const allExpenses = await Expense.findByUserId(userId);
    const monthlyExpenses = allExpenses.filter(expense => {
      const expenseDate = new Date(expense.date);
      return expenseDate >= startDate && expenseDate <= endDate;
    });
    
    // Convert to MOZE CSV format
    const csvRows = [];
    
    // Add header row (matching MOZE.csv format)
    csvRows.push('帳戶,幣種,記錄類型,主類別,子類別,金額,手續費,折扣,名稱,商家,日期,時間,專案,描述,標籤,對象');
    
    // Process each expense
    for (const expense of monthlyExpenses) {
      try {
        // Get group details
        let groupName = '';
        if (expense.group) {
          const group = await Group.findById(expense.group);
          groupName = group ? group.name : '';
        }
        
        // Parse category (format: "主類別 - 子類別")
        const categoryParts = expense.category ? expense.category.split(' - ') : ['其他', '其他'];
        const mainCategory = categoryParts[0] || '其他';
        const subCategory = categoryParts[1] || '其他';
        
        // Find user's split amount (this is what the user owes for this expense)
        const userSplit = expense.splits.find(split => 
          (split.user === userId || split.userId === userId)
        );
        const userAmount = userSplit ? userSplit.amount : 0;
        
        // Format date and time
        const expenseDate = new Date(expense.date);
        const dateStr = `${expenseDate.getFullYear()}/${expenseDate.getMonth() + 1}/${expenseDate.getDate()}`;
        const timeStr = `${expenseDate.getHours().toString().padStart(2, '0')}:${expenseDate.getMinutes().toString().padStart(2, '0')}`;
        
        // Create CSV row (matching MOZE format)
        // Use user's split amount (their portion of the expense)
        const amount = -userAmount; // Negative for expenses (MOZE convention)
        
        // Get group name for tags field
        let groupTag = '';
        if (expense.group) {
          try {
            const Group = require('../models/Group');
            const group = await Group.findById(expense.group);
            groupTag = group ? `#${group.name}` : ''; // Add # prefix to group name
          } catch (err) {
            console.error('Error fetching group for CSV:', err);
          }
        }
        
        // Debug: Log the expense notes field
        console.log('Expense ID:', expense.id, 'Description:', expense.description, 'Notes:', expense.notes);
        
        // Ensure notes field is properly handled and escape any commas
        const notesField = (expense.notes || '').replace(/,/g, '，'); // Replace commas with Chinese comma
        const descriptionField = (expense.description || '').replace(/,/g, '，');
        
        const csvRow = [
          '錢包', // 帳戶 (Account)
          expense.currency || 'TWD', // 幣種 (Currency)
          '支出', // 記錄類型 (Record Type)
          mainCategory, // 主類別 (Main Category)
          subCategory, // 子類別 (Sub Category)
          amount, // 金額 (Amount) - user's split amount
          0, // 手續費 (Fee)
          0, // 折扣 (Discount)
          descriptionField, // 名稱 (Name) - use description
          '', // 商家 (Merchant) - blank as requested
          dateStr, // 日期 (Date)
          timeStr, // 時間 (Time)
          expense.project || '', // 專案 (Project) - new field
          notesField, // 描述 (Description) - use notes field for description
          groupTag, // 標籤 (Tags) - group name with # prefix
          '' // 對象 (Target)
        ].join(',');
        
        csvRows.push(csvRow);
      } catch (error) {
        console.error('Error processing expense for CSV:', error);
      }
    }
    
    const csvContent = csvRows.join('\n');
    
    // Set headers for CSV download
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="expenses_${year}_${month.toString().padStart(2, '0')}.csv"`);
    
    // Add BOM for proper UTF-8 encoding in Excel
    res.write('\ufeff');
    res.end(csvContent);
    
  } catch (error) {
    console.error('Error exporting CSV:', error);
    res.status(500).json({ error: 'Failed to export CSV' });
  }
});

// Admin: Export all members' expenses as CSV
router.get('/export-all/:year/:month', authMiddleware, async (req, res) => {
  try {
    const { year, month } = req.params;
    const { groupId } = req.query;
    const userId = req.user.id;
    
    // Check if user is admin
    const currentUser = await User.findById(userId);
    if (!currentUser || currentUser.email !== 'little880536@gmail.com') {
      return res.status(403).json({ error: 'Admin access required' });
    }
    
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID is required' });
    }
    
    // Create date range for the month
    const startDate = new Date(year, month - 1, 1);
    const endDate = new Date(year, month, 0, 23, 59, 59, 999);
    
    // Get expenses for the specific group
    const expenses = await Expense.findByGroupId(groupId);
    
    // Filter by date
    const monthlyExpenses = expenses.filter(expense => {
      const expenseDate = new Date(expense.date);
      return expenseDate >= startDate && expenseDate <= endDate;
    });
    
    // Get group name
    const group = await Group.findById(groupId);
    const groupName = group ? group.name : 'Unknown Group';
    
    // Convert to CSV format
    const csvRows = [];
    
    // Add header row
    csvRows.push('User Name,User Email,Group,Date,Description,Category,Amount,Currency,User Split,Notes,Project');
    
    // Process each expense
    for (const expense of monthlyExpenses) {
      try {
        // Process each split (each user involved in this expense)
        for (const split of expense.splits || []) {
          const splitUserId = split.user || split.userId;
          if (!splitUserId) continue;
          
          // Get user details for this split
          const user = await User.findById(splitUserId);
          const userName = user ? (user.name || user.email) : 'Unknown';
          const userEmail = user ? user.email : '';
          
          // Format date
          const expenseDate = new Date(expense.date);
          const dateStr = expenseDate.toLocaleDateString();
          
          // Escape commas in text fields
          const description = (expense.description || '').replace(/,/g, '，');
          const notes = (expense.notes || '').replace(/,/g, '，');
          const project = (expense.project || '').replace(/,/g, '，');
          
          const csvRow = [
            userName,
            userEmail,
            groupName,
            dateStr,
            description,
            expense.category || '',
            expense.amount || 0,
            expense.currency || 'TWD',
            split.amount || 0,
            notes,
            project
          ].join(',');
          
          csvRows.push(csvRow);
        }
      } catch (error) {
        console.error('Error processing expense for admin CSV:', error);
      }
    }
    
    const csvContent = csvRows.join('\n');
    
    // Set headers for CSV download
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${groupName.replace(/[^a-zA-Z0-9]/g, '_')}_expenses_${year}_${month.toString().padStart(2, '0')}.csv"`);
    
    // Add BOM for proper UTF-8 encoding in Excel
    res.write('\ufeff');
    res.end(csvContent);
    
  } catch (error) {
    console.error('Error exporting admin CSV:', error);
    res.status(500).json({ error: 'Failed to export all members data' });
  }
});

// Get group expenses for matrix view (admin only)
router.get('/group-matrix/:year/:month', authMiddleware, async (req, res) => {
  try {
    const { year, month } = req.params;
    const { groupId } = req.query;
    const userId = req.user.id;
    
    // Check if user is admin
    const currentUser = await User.findById(userId);
    if (!currentUser || currentUser.email !== 'little880536@gmail.com') {
      return res.status(403).json({ error: 'Admin access required' });
    }
    
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID is required' });
    }
    
    // Create date range for the month
    const startDate = new Date(year, month - 1, 1);
    const endDate = new Date(year, month, 0, 23, 59, 59, 999);
    
    // Get group and expenses for the specific group
    const group = await Group.findById(groupId);
    const groupTargetCurrency = group?.targetCurrency || null;
    const expenses = await Expense.findByGroupId(groupId);
    
    // Filter by date
    const monthlyExpenses = expenses.filter(expense => {
      const expenseDate = new Date(expense.date);
      return expenseDate >= startDate && expenseDate <= endDate;
    });

    const userCache = new Map();
    const getCachedUser = async (id) => {
      if (!id) return null;
      if (userCache.has(id)) return userCache.get(id);
      const u = await User.findById(id);
      userCache.set(id, u || null);
      return u || null;
    };
    
    // Apply group targetCurrency conversion (if configured) and enhance splits with user names
    const expensesWithUserNames = await Promise.all(
      monthlyExpenses.map(async (expense) => {
        const conversion = groupTargetCurrency
          ? await safeConvertExpense(expense, groupTargetCurrency)
          : null;
        const effectiveCurrency = conversion ? conversion.targetCurrency : (expense.currency || 'TWD');
        const effectiveAmount = conversion ? conversion.amount : expense.amount;
        const effectivePaidBy = conversion ? conversion.paidBy : expense.paidBy;
        const effectiveSplits = conversion ? conversion.splits : (expense.splits || []);

        const enhancedSplits = await Promise.all(
          effectiveSplits.map(async (split) => {
            const splitUserId = split.user || split.userId;
            if (splitUserId) {
              const user = await getCachedUser(splitUserId);
              return {
                ...split,
                userName: user ? (user.name || user.email) : 'Unknown User'
              };
            }
            return split;
          })
        );
        
        return {
          ...expense,
          originalCurrency: expense.currency || 'TWD',
          originalAmount: expense.amount,
          currency: effectiveCurrency,
          amount: effectiveAmount,
          paidBy: effectivePaidBy,
          conversion: conversion || null,
          splits: enhancedSplits
        };
      })
    );
    
    res.json(expensesWithUserNames);
    
  } catch (error) {
    console.error('Error fetching group matrix data:', error);
    res.status(500).json({ error: 'Failed to fetch group matrix data' });
  }
});

module.exports = router;
