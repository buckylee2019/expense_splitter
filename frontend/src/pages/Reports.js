import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import api from '../services/api';
import CategoryPieChart, { getExpenseCurrencies, parseCategory } from '../components/CategoryPieChart';
import '../styles/Reports.css';

const Reports = () => {
  const [selectedYear, setSelectedYear] = useState(new Date().getFullYear());
  const [selectedMonth, setSelectedMonth] = useState(new Date().getMonth() + 1);
  const [reportData, setReportData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [currentUser, setCurrentUser] = useState(null);
  const [groups, setGroups] = useState([]);
  const [selectedGroupId, setSelectedGroupId] = useState('');
  const [displayMode, setDisplayMode] = useState('list'); // 'list' or 'matrix'
  const [exportType, setExportType] = useState('personal'); // 'personal', 'all-members', 'group-balances'
  // Pie chart selection; the expense details below are filtered the same way
  const [chartCurrency, setChartCurrency] = useState(null);
  const [chartCategory, setChartCategory] = useState({ main: null, sub: null });

  // Generate year options (current year and previous 5 years)
  const yearOptions = [];
  const currentYear = new Date().getFullYear();
  for (let i = 0; i < 6; i++) {
    yearOptions.push(currentYear - i);
  }

  const monthOptions = [
    { value: 1, label: '1月 January' },
    { value: 2, label: '2月 February' },
    { value: 3, label: '3月 March' },
    { value: 4, label: '4月 April' },
    { value: 5, label: '5月 May' },
    { value: 6, label: '6月 June' },
    { value: 7, label: '7月 July' },
    { value: 8, label: '8月 August' },
    { value: 9, label: '9月 September' },
    { value: 10, label: '10月 October' },
    { value: 11, label: '11月 November' },
    { value: 12, label: '12月 December' }
  ];

  const activeGroupId = exportType !== 'personal' ? selectedGroupId : '';
  const activeGroupName = activeGroupId
    ? (groups.find(g => g.id === activeGroupId)?.name || reportData?.groupName || '')
    : '';

  useEffect(() => {
    fetchCurrentUser();
  }, []);

  useEffect(() => {
    fetchReport();
    setChartCurrency(null);
    setChartCategory({ main: null, sub: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedYear, selectedMonth, activeGroupId, exportType]);

  const fetchCurrentUser = async () => {
    try {
      const response = await api.get('/api/users/profile');
      setCurrentUser(response.data);
      
      // If admin, fetch groups
      if (response.data.email === 'little880536@gmail.com') {
        const groupsResponse = await api.get('/api/groups');
        setGroups(groupsResponse.data);
      }
    } catch (err) {
      console.error('Failed to fetch current user:', err);
    }
  };

  const fetchReport = async () => {
    try {
      setLoading(true);
      setError('');

      const params = new URLSearchParams();
      if (activeGroupId) {
        params.set('groupId', activeGroupId);
        if (exportType === 'all-members') {
          params.set('scope', 'group');
        }
      }
      const query = params.toString();
      const response = await api.get(
        `/api/reports/monthly/${selectedYear}/${selectedMonth}${query ? `?${query}` : ''}`
      );
      setReportData(response.data);
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to fetch report');
      setReportData(null);
    } finally {
      setLoading(false);
    }
  };

  const handleUnifiedExport = async () => {
    if (exportType === 'personal') {
      await handleExportCSV();
    } else if (exportType === 'all-members') {
      await handleExportAllMembers();
    } else if (exportType === 'group-balances') {
      await exportGroupBalancesCSV();
    }
  };

  const handleExportAllMembers = async () => {
    if (!selectedGroupId) {
      setError('Please select a group first');
      return;
    }
    
    if (displayMode === 'matrix') {
      exportAdminMatrixCSV();
      return;
    }
    
    try {
      setExporting(true);
      
      const response = await api.get(`/api/reports/export-all/${selectedYear}/${selectedMonth}?groupId=${selectedGroupId}`, {
        responseType: 'blob'
      });
      
      // Get group name for filename
      const selectedGroup = groups.find(g => g.id === selectedGroupId);
      const groupName = selectedGroup ? selectedGroup.name.replace(/[^a-zA-Z0-9\u4e00-\u9fff]/g, '_') : 'group';
      
      // Create download link
      const blob = new Blob([response.data], { type: 'text/csv;charset=utf-8;' });
      const link = document.createElement('a');
      const url = URL.createObjectURL(blob);
      link.setAttribute('href', url);
      link.setAttribute('download', `${groupName}_expenses_${selectedYear}_${selectedMonth.toString().padStart(2, '0')}.csv`);
      link.style.visibility = 'hidden';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to export all members data');
    } finally {
      setExporting(false);
    }
  };

  const escapeCsvCell = (value) => {
    const str = String(value ?? '');
    if (/[",\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const exportAdminMatrixCSV = async () => {
    try {
      setExporting(true);
      
      // Get group expenses data
      const response = await api.get(`/api/reports/group-matrix/${selectedYear}/${selectedMonth}?groupId=${selectedGroupId}`);
      const groupExpenses = response.data;
      
      // Build matrix data keyed per expense so duplicate descriptions never overwrite each other
      const allUsers = new Map();
      const expenseRows = groupExpenses.map(expense => {
        const userAmounts = {};
        expense.splits?.forEach(split => {
          const userId = split.user || split.userId;
          if (userId) {
            if (split.userName) {
              allUsers.set(userId, split.userName);
            }
            userAmounts[userId] = (userAmounts[userId] || 0) + (Number(split.amount) || 0);
          }
        });
        return {
          id: expense.id,
          description: expense.description || '',
          userAmounts
        };
      });

      const users = Array.from(allUsers.entries()).map(([id, name]) => ({ id, name }));

      // Create CSV content
      const csvRows = [];
      
      // Header row
      const headerRow = ['', ...users.map(user => escapeCsvCell(user.name))];
      csvRows.push(headerRow.join(','));
      
      // Data rows
      expenseRows.forEach(({ description, userAmounts }) => {
        const row = [escapeCsvCell(description), ...users.map(user => userAmounts[user.id] || 0)];
        csvRows.push(row.join(','));
      });
      
      // Calculate total paid by each user and add as negative row
      const totalPaidByUser = {};
      groupExpenses.forEach(expense => {
        if (expense.isMultiplePayers && Array.isArray(expense.paidBy)) {
          expense.paidBy.forEach(payer => {
            if (payer.userId) {
              totalPaidByUser[payer.userId] = (totalPaidByUser[payer.userId] || 0) + (Number(payer.amount) || 0);
            }
          });
        } else if (expense.paidBy) {
          totalPaidByUser[expense.paidBy] = (totalPaidByUser[expense.paidBy] || 0) + (Number(expense.amount) || 0);
        }
      });
      
      // Add "total paid by you" row with negative values
      const totalPaidRow = ['total paid by you', ...users.map(user => -(totalPaidByUser[user.id] || 0))];
      csvRows.push(totalPaidRow.join(','));

      const csvContent = csvRows.join('\n');
      
      // Get group name for filename
      const selectedGroup = groups.find(g => g.id === selectedGroupId);
      const groupName = selectedGroup ? selectedGroup.name.replace(/[^a-zA-Z0-9\u4e00-\u9fff]/g, '_') : 'group';
      
      // Download CSV
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const link = document.createElement('a');
      const url = URL.createObjectURL(blob);
      link.setAttribute('href', url);
      link.setAttribute('download', `${groupName}_matrix_${selectedYear}_${selectedMonth.toString().padStart(2, '0')}.csv`);
      link.style.visibility = 'hidden';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to export matrix data');
    } finally {
      setExporting(false);
    }
  };

  const handleExportCSV = async () => {
    try {
      setExporting(true);
      
      const response = await api.get(`/api/reports/export/${selectedYear}/${selectedMonth}`, {
        responseType: 'blob'
      });
      
      // Create download link
      const blob = new Blob([response.data], { type: 'text/csv;charset=utf-8;' });
      const link = document.createElement('a');
      const url = URL.createObjectURL(blob);
      link.setAttribute('href', url);
      link.setAttribute('download', `expenses_${selectedYear}_${selectedMonth.toString().padStart(2, '0')}.csv`);
      link.style.visibility = 'hidden';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to export CSV');
    } finally {
      setExporting(false);
    }
  };

  const exportGroupBalancesCSV = async () => {
    if (!selectedGroupId) {
      setError('Please select a group first');
      return;
    }

    try {
      setExporting(true);
      
      // Get group-wide optimized transfers
      const response = await api.get(`/api/balances/group/${selectedGroupId}/optimized`);
      const balancesData = response.data;
      
      if (!balancesData.optimizedTransfers || balancesData.optimizedTransfers.length === 0) {
        setError('No balance data found for this group');
        return;
      }

      // Get group info
      const groupResponse = await api.get(`/api/groups/${selectedGroupId}`);
      const groupName = groupResponse.data.name;

      // Create CSV content
      let csvContent = `Group Balance Report - ${groupName}\n`;
      csvContent += `Generated on: ${new Date().toLocaleDateString()}\n`;
      csvContent += `Optimized Transfers (${balancesData.transferCount} transactions)\n\n`;
      csvContent += `From,To,Amount,Currency\n`;

      // Process optimized transfers
      balancesData.optimizedTransfers.forEach(transfer => {
        csvContent += `${transfer.fromName},${transfer.toName},${transfer.amount},${transfer.currency}\n`;
      });

      // Add summary
      csvContent += `\nSummary\n`;
      csvContent += `Total Optimized Transfers,${balancesData.transferCount}\n`;
      csvContent += `Total Transfer Amount,${balancesData.totalTransferAmount}\n`;
      csvContent += `Savings vs Individual Settlements,${balancesData.savingsPercentage}%\n`;

      // Create and download file
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const link = document.createElement('a');
      const url = URL.createObjectURL(blob);
      link.setAttribute('href', url);
      link.setAttribute('download', `${groupName.replace(/[^a-zA-Z0-9\u4e00-\u9fff]/g, '_')}_balances_${new Date().toISOString().split('T')[0]}.csv`);
      link.style.visibility = 'hidden';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to export group balances');
    } finally {
      setExporting(false);
    }
  };

  const exportMatrixCSV = () => {
    if (!reportData || !reportData.expenses.length) return;

    // Build matrix data
    const allUsers = new Map();
    const expenseMatrix = {};

    reportData.expenses.forEach(expense => {
      expense.splits?.forEach(split => {
        const userId = split.user || split.userId;
        if (userId && split.userName) {
          allUsers.set(userId, split.userName);
        }
      });
      expenseMatrix[expense.description] = {};
    });

    const users = Array.from(allUsers.entries()).map(([id, name]) => ({ id, name }));

    reportData.expenses.forEach(expense => {
      expense.splits?.forEach(split => {
        const userId = split.user || split.userId;
        if (userId) {
          expenseMatrix[expense.description][userId] = split.amount || 0;
        }
      });
    });

    // Create CSV content
    const csvRows = [];
    
    // Header row
    const headerRow = ['', ...users.map(user => user.name)];
    csvRows.push(headerRow.join(','));
    
    // Data rows
    Object.entries(expenseMatrix).forEach(([expenseName, userAmounts]) => {
      const row = [expenseName, ...users.map(user => userAmounts[user.id] || 0)];
      csvRows.push(row.join(','));
    });

    const csvContent = csvRows.join('\n');
    
    // Download CSV
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);
    link.setAttribute('href', url);
    link.setAttribute('download', `matrix_expenses_${selectedYear}_${selectedMonth.toString().padStart(2, '0')}.csv`);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const formatCurrency = (amount, currency = 'TWD') => {
    return `${currency} ${amount.toFixed(2)}`;
  };

  // Currencies in this month's report, most-used first. Totals are kept per
  // currency because there is no FX conversion.
  const reportCurrencies = reportData
    ? Object.entries(reportData.summary.byCurrency)
        .sort(([, a], [, b]) => b.count - a.count)
        .map(([currency]) => currency)
    : [];
  const primaryCurrency = reportCurrencies[0];

  // Expenses matching the active group (defensive) and pie chart selection (currency, then category)
  const allExpenses = (reportData ? reportData.expenses : []).filter(expense => (
    !activeGroupId || expense.group === activeGroupId
  ));
  const expenseCurrencies = getExpenseCurrencies(allExpenses);
  const activeCurrency = expenseCurrencies.includes(chartCurrency) ? chartCurrency : expenseCurrencies[0];
  const filteredExpenses = allExpenses.filter(expense => {
    if ((expense.currency || 'TWD') !== activeCurrency) return false;
    if (!chartCategory.main) return true;
    const { main, sub } = parseCategory(expense.category);
    if (main !== chartCategory.main) return false;
    return !chartCategory.sub || (sub || '其他') === chartCategory.sub;
  });
  const isFiltered = filteredExpenses.length !== allExpenses.length;

  const handleChartCurrencyChange = (currency) => {
    setChartCurrency(currency);
    // The drilled-in category may not exist in the other currency
    setChartCategory({ main: null, sub: null });
  };

  const formatDate = (dateString) => {
    const date = new Date(dateString);
    return date.toLocaleDateString('zh-TW', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    });
  };

  const formatTime = (dateString) => {
    const date = new Date(dateString);
    return date.toLocaleTimeString('zh-TW', {
      hour: '2-digit',
      minute: '2-digit'
    });
  };

  const renderMatrixView = () => {
    if (!reportData || !filteredExpenses.length) return null;

    // Collect unique users and preserve one row per expense (even with duplicate descriptions)
    const allUsers = new Map();
    const sortedExpenses = [...filteredExpenses].sort((a, b) => new Date(b.date) - new Date(a.date));
    const expenseRows = sortedExpenses.map((expense, idx) => {
      const userAmounts = {};
      expense.splits?.forEach(split => {
        const userId = split.user || split.userId;
        if (userId) {
          if (split.userName) {
            allUsers.set(userId, split.userName);
          }
          userAmounts[userId] = (userAmounts[userId] || 0) + (Number(split.amount) || 0);
        }
      });
      return {
        key: expense.id || `${expense.description}-${idx}`,
        description: expense.description,
        userAmounts
      };
    });

    const users = Array.from(allUsers.entries()).map(([id, name]) => ({ id, name }));

    return (
      <div className="matrix-view">
        <div className="matrix-table-container">
          <table className="matrix-table">
            <thead>
              <tr>
                <th className="expense-header"></th>
                {users.map(user => (
                  <th key={user.id} className="user-header">
                    {user.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {expenseRows.map(({ key, description, userAmounts }) => (
                <tr key={key}>
                  <td className="expense-name">{description}</td>
                  {users.map(user => {
                    const amt = userAmounts[user.id] || 0;
                    return (
                      <td key={user.id} className="amount-cell">
                        {amt ? Number(amt).toFixed(2) : 0}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  };

  return (
    <div className="reports">
      <div className="page-header">
        <h1> Monthly Expense Report</h1>
        <p>View and export your monthly expense data</p>
      </div>

      {/* Date Selection */}
      <div className="report-controls card">
        <div className="date-selectors">
          <div className="form-group">
            <label htmlFor="year">Year 年份</label>
            <select
              id="year"
              value={selectedYear}
              onChange={(e) => setSelectedYear(parseInt(e.target.value))}
            >
              {yearOptions.map(year => (
                <option key={year} value={year}>{year}</option>
              ))}
            </select>
          </div>

          <div className="form-group">
            <label htmlFor="month">Month 月份</label>
            <select
              id="month"
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(parseInt(e.target.value))}
            >
              {monthOptions.map(month => (
                <option key={month.value} value={month.value}>
                  {month.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="report-actions">
          <div className="form-group">
            <label htmlFor="export-type">Export Type</label>
            <select
              id="export-type"
              value={exportType}
              onChange={(e) => setExportType(e.target.value)}
              className="export-type-selector"
            >
              <option value="personal">Personal Expenses CSV</option>
              {currentUser && currentUser.email === 'little880536@gmail.com' && (
                <>
                  <option value="all-members">All Members Expenses CSV</option>
                  <option value="group-balances">Group Balances CSV</option>
                </>
              )}
            </select>
          </div>
          
          {(exportType === 'all-members' || exportType === 'group-balances') && currentUser && currentUser.email === 'little880536@gmail.com' && (
            <div className="form-group">
              <label htmlFor="group-select">Select Group</label>
              <select
                id="group-select"
                value={selectedGroupId}
                onChange={(e) => setSelectedGroupId(e.target.value)}
                className="group-selector"
              >
                <option value="">Choose a group...</option>
                {groups.map(group => (
                  <option key={group.id} value={group.id}>
                    {group.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          
          {exportType === 'all-members' && currentUser && currentUser.email === 'little880536@gmail.com' && (
            <div className="form-group">
              <label htmlFor="display-mode">Display Mode</label>
              <select
                id="display-mode"
                value={displayMode}
                onChange={(e) => setDisplayMode(e.target.value)}
                className="display-mode-selector"
              >
                <option value="list">List View</option>
                <option value="matrix">Matrix View (Users × Expenses)</option>
              </select>
            </div>
          )}
          
          <button
            onClick={handleUnifiedExport}
            disabled={exporting || (exportType !== 'personal' && !selectedGroupId)}
            className="button primary"
          >
            {exporting ? '📤 Exporting...' : '📥 Export'}
          </button>
        </div>
      </div>

      {error && <div className="error-message">{error}</div>}

      {/* Report Summary */}
      {reportData && (
        <>
          <div className="report-summary card">
            <h2>📈 Summary for {selectedYear}/{selectedMonth}{activeGroupName ? ` · ${activeGroupName}` : ''}</h2>
            
            <div className="summary-stats">
              <div className="stat-item">
                <span className="stat-label">Total Expenses</span>
                <span className="stat-value">{reportData.summary.totalExpenses}</span>
              </div>
              
              <div className="stat-item">
                <span className="stat-label">Total Amount</span>
                <div className="stat-values">
                  {reportCurrencies.map(currency => (
                    <span key={currency} className="stat-value">
                      {formatCurrency(reportData.summary.byCurrency[currency].totalAmount, currency)}
                    </span>
                  ))}
                </div>
              </div>

              <div className="stat-item">
                <span className="stat-label">Amount Paid</span>
                <div className="stat-values">
                  {reportCurrencies.map(currency => (
                    <span key={currency} className="stat-value paid">
                      {formatCurrency(reportData.summary.byCurrency[currency].totalPaid, currency)}
                    </span>
                  ))}
                </div>
              </div>

              <div className="stat-item">
                <span className="stat-label">Net Balance</span>
                <div className="stat-values">
                  {reportCurrencies.map(currency => {
                    const owed = reportData.summary.byCurrency[currency].totalOwed;
                    return (
                      <span key={currency} className={`stat-value ${owed >= 0 ? 'owed' : 'owing'}`}>
                        {owed >= 0 ? '+' : ''}{formatCurrency(owed, currency)}
                      </span>
                    );
                  })}
                </div>
                <small className="stat-note">
                  {reportCurrencies.length > 1
                    ? 'Per currency: + you are owed, − you owe'
                    : (reportData.summary.byCurrency[primaryCurrency]?.totalOwed ?? 0) >= 0 ? 'You are owed money' : 'You owe money'}
                </small>
              </div>
            </div>

            {/* Category Pie Chart */}
            <div className="chart-section">
              <h2>Category Distribution</h2>
              <CategoryPieChart
                expenses={allExpenses}
                title={`Expenses by Category - ${selectedYear}/${selectedMonth}${activeGroupName ? ` (${activeGroupName})` : ''}`}
                currency={activeCurrency}
                onCurrencyChange={handleChartCurrencyChange}
                mainCategory={chartCategory.main}
                subCategory={chartCategory.sub}
                onCategoryChange={(main, sub) => setChartCategory({ main, sub })}
              />
            </div>

            {/* Category Breakdown */}
            {Object.keys(reportData.summary.byCategory).length > 0 && (
              <div className="category-breakdown">
                <h3><i className="fi fi-rr-calculator"></i> By Category</h3>
                <div className="category-list">
                  {Object.entries(reportData.summary.byCategory)
                    // Sort by the most-used currency first, then the others in order
                    .sort(([, a], [, b]) => {
                      for (const currency of reportCurrencies) {
                        const diff = (b[currency] || 0) - (a[currency] || 0);
                        if (diff !== 0) return diff;
                      }
                      return 0;
                    })
                    .map(([category, amounts]) => (
                      <div key={category} className="category-item">
                        <span className="category-name">{category}</span>
                        <span className="category-amount">
                          {reportCurrencies
                            .filter(currency => amounts[currency])
                            .map((currency, idx, arr) => (
                              <span key={currency} className="category-amount-part">
                                {formatCurrency(amounts[currency], currency)}
                                {idx < arr.length - 1 ? ' ·' : ''}
                              </span>
                            ))}
                        </span>
                      </div>
                    ))}
                </div>
              </div>
            )}

            {/* Currency Breakdown */}
            {Object.keys(reportData.summary.byCurrency).length > 1 && (
              <div className="currency-breakdown">
                <h3>💱 By Currency</h3>
                <div className="currency-list">
                  {reportCurrencies.map(currency => (
                    <div key={currency} className="currency-item">
                      <span className="currency-name">
                        {currency} ({reportData.summary.byCurrency[currency].count} expenses)
                      </span>
                      <span className="currency-amount">
                        {formatCurrency(reportData.summary.byCurrency[currency].totalAmount, currency)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Expense List */}
          <div className="expense-list-section card">
            <h2>
              📋 Expense Details{activeGroupName ? ` — ${activeGroupName}` : ''} ({isFiltered
                ? `${filteredExpenses.length} of ${allExpenses.length}`
                : allExpenses.length} items)
            </h2>

            {isFiltered && (
              <div className="details-filter">
                <span className="details-filter-label">Filtered by chart:</span>
                {expenseCurrencies.length > 1 && <span className="details-filter-chip">{activeCurrency}</span>}
                {chartCategory.main && <span className="details-filter-chip">{chartCategory.main}</span>}
                {chartCategory.sub && <span className="details-filter-chip">{chartCategory.sub}</span>}
                {chartCategory.main && (
                  <button
                    type="button"
                    className="details-filter-clear"
                    onClick={() => setChartCategory({ main: null, sub: null })}
                  >
                    Clear category
                  </button>
                )}
              </div>
            )}

            {allExpenses.length === 0 ? (
              <div className="no-expenses">
                <p>No expenses found for {selectedYear}/{selectedMonth}{activeGroupName ? ` in ${activeGroupName}` : ''}</p>
                <Link to="/groups" className="button primary">
                  Add Some Expenses
                </Link>
              </div>
            ) : exportType === 'all-members' && displayMode === 'matrix' ? (
              renderMatrixView()
            ) : (
              <div className="expenses-table">
                <div className="table-header">
                  <div className="col-date">Date</div>
                  <div className="col-description">Description</div>
                  <div className="col-category">Category</div>
                  <div className="col-amount">Amount</div>
                  <div className="col-group">Group</div>
                  <div className="col-status">Status</div>
                </div>
                
                <div className="table-body">
                  {[...filteredExpenses]
                    .sort((a, b) => new Date(b.date) - new Date(a.date))
                    .map(expense => (
                      <div key={expense.id} className="table-row">
                        <div className="col-date">
                          <div className="date">{formatDate(expense.date)}</div>
                          <div className="time">{formatTime(expense.date)}</div>
                        </div>
                        
                        <div className="col-description">
                          <div className="description">{expense.description}</div>
                        </div>
                        
                        <div className="col-category">
                          <span className="category-tag">{expense.category}</span>
                        </div>
                        
                        <div className="col-amount">
                          <div className="amount">
                            {formatCurrency(
                              expense.isPaidByUser ? expense.amount : expense.userAmount,
                              expense.currency
                            )}
                          </div>
                        </div>
                        
                        <div className="col-group">
                          <span className="group-name">{expense.groupName || 'Personal'}</span>
                        </div>
                        
                        <div className="col-status">
                          <span className={`status-badge ${expense.isPaidByUser ? 'paid' : 'owed'}`}>
                            {expense.isPaidByUser ? 'Paid by You' : 'You Owe'}
                          </span>
                        </div>
                      </div>
                    ))}
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};

export default Reports;
