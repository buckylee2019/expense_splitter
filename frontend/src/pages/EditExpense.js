import React, { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import api from '../services/api';
import CategoryPopup from '../components/CategoryPopup';
import PopupSelector from '../components/PopupSelector';
import SplitConfigPopup from '../components/SplitConfigPopup';
import PaidByPopup from '../components/PaidByPopup';
import MultiplePaidByPopup from '../components/MultiplePaidByPopup';
import { parseCategoryString } from '../data/expenseCategories';
import { toDatetimeLocal } from '../utils/dateUtils';
import ReceiptItemsEditor from '../components/ReceiptItemsEditor';
import ReceiptScanner from '../components/ReceiptScanner';
import { getExpenseReceipts } from '../utils/imageUtils';
import { applyReceiptScanResult } from '../utils/receiptMerge';
import { computeItemizedSplits } from '../utils/itemizedSplit';
import { netOfRefund, beforeRefund, cleanTaxRefund } from '../utils/taxRefund';
import { computeEqualSplits, computeWeightedSplits, inferWeightsFromSplits } from '../utils/splitUtils';
import ExchangeRateField from '../components/ExchangeRateField';
import {
  getGroupedCurrencyOptions,
  getCurrencySymbol as lookupCurrencySymbol,
  formatCurrencyTriggerLabel,
  buildCustomCurrencyOption
} from '../data/currencies';

const EditExpense = () => {
  const { groupId, expenseId } = useParams();
  const navigate = useNavigate();
  
  const [group, setGroup] = useState(null);
  const [currentUser, setCurrentUser] = useState(null);
  const [formData, setFormData] = useState({
    description: '',
    amount: '',
    currency: 'TWD',
    category: '',
    project: '',
    date: toDatetimeLocal(),
    splitType: 'equal',
    paidBy: '',
    notes: ''
  });
  const [exchangeRateOverride, setExchangeRateOverride] = useState(null);
  const [splits, setSplits] = useState([]);
  const [weights, setWeights] = useState([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  
  // Popup states
  const [showCategoryPopup, setShowCategoryPopup] = useState(false);
  const [showProjectPopup, setShowProjectPopup] = useState(false);
  const [showCurrencyPopup, setShowCurrencyPopup] = useState(false);
  const [showPaidByPopup, setShowPaidByPopup] = useState(false);
  const [showMultiplePaidByPopup, setShowMultiplePaidByPopup] = useState(false);
  const [showSplitConfigPopup, setShowSplitConfigPopup] = useState(false);
  
  // Multiple payers state
  const [isMultiplePayers, setIsMultiplePayers] = useState(false);
  const [multiplePayers, setMultiplePayers] = useState([]);

  // Itemized (receipt) split: { items, adjustments, taxRefund } when splitType is 'itemized'
  const [itemized, setItemized] = useState(null);
  const [initialReceipts, setInitialReceipts] = useState([]);
  const [attachedReceipts, setAttachedReceipts] = useState([]);
  const [receiptsDirty, setReceiptsDirty] = useState(false);
  const [pendingReceiptCount, setPendingReceiptCount] = useState(0);
  const [receiptWarning, setReceiptWarning] = useState('');
  const [scanning, setScanning] = useState(false);

  useEffect(() => {
    const fetchData = async () => {
      try {
        setLoading(true);
        
        const [userRes, groupRes, expenseRes] = await Promise.all([
          api.get('/api/users/profile'),
          api.get(`/api/groups/${groupId}`),
          api.get(`/api/expenses/${expenseId}`)
        ]);

        setCurrentUser(userRes.data);
        setGroup(groupRes.data);
        
        const expense = expenseRes.data;
        
        // Handle multiple payers vs single payer
        const isMultiple = expense.isMultiplePayers && Array.isArray(expense.paidBy);
        setIsMultiplePayers(isMultiple);
        
        if (isMultiple) {
          // Initialize multiple payers
          const payers = groupRes.data.members.map(member => {
            const existingPayer = expense.paidBy.find(p => p.userId === member.user);
            return {
              userId: member.user,
              userName: member.userName,
              amount: existingPayer ? existingPayer.amount : 0,
              included: existingPayer ? existingPayer.amount > 0 : false
            };
          });
          setMultiplePayers(payers);
        }
        
        setFormData({
          description: expense.description,
          // For itemized expenses the form shows the bill before any tax refund (see netOfRefund)
          amount: (expense.splitType === 'itemized'
            ? beforeRefund(expense.amount, expense.taxRefund, expense.currency || 'TWD')
            : expense.amount).toString(),
          currency: expense.currency || 'TWD',
          category: expense.category || '',
          project: expense.project || '',
          date: toDatetimeLocal(expense.date),
          paidBy: isMultiple ? '' : expense.paidBy,
          splitType: expense.splitType || 'equal',
          notes: expense.notes || ''
        });
        setExchangeRateOverride(expense.exchangeRateOverride || null);
        if (expense.splitType === 'itemized') {
          setItemized({
            items: expense.items || [],
            adjustments: expense.adjustments || [],
            taxRefund: expense.taxRefund || null
          });
        }
        const existingReceipts = getExpenseReceipts(expense);
        setInitialReceipts(existingReceipts);
        setAttachedReceipts(existingReceipts);
        setReceiptsDirty(false);
        setPendingReceiptCount(0);
        setReceiptWarning('');
        setScanning(false);
        
        // Initialize weights for all group members (uses saved weights when valid,
        // otherwise infers accurate weights from saved amounts for legacy expenses)
        const initialWeights = inferWeightsFromSplits(
          groupRes.data.members,
          expense.splits,
          expense.amount,
          expense.splitType || 'equal'
        );
        const initialWeightMap = new Map(initialWeights.map(w => [w.userId, w.weight]));

        // Create splits for all group members
        const allMemberSplits = groupRes.data.members.map(member => {
          const existingSplit = expense.splits?.find(split => 
            (split.userId || split.user) === member.user
          );
          
          return {
            userId: member.user,
            user: member.user,
            userName: member.userName,
            amount: existingSplit ? existingSplit.amount : 0,
            weight: initialWeightMap.get(member.user) ?? 0,
            included: existingSplit ? existingSplit.amount > 0 : false
          };
        });
        
        setSplits(allMemberSplits);
        setWeights(initialWeights);
        setError('');
      } catch (err) {
        setError('Failed to load expense details');
        console.error('Edit expense fetch error:', err);
      } finally {
        setLoading(false);
      }
    };

    fetchData();
  }, [groupId, expenseId]);

  // Helper function to get currency symbol
  const getCurrencySymbol = (curr) => lookupCurrencySymbol(curr, { twdSymbol: 'TWD' });

  const handleChange = (e) => {
    const { name, value } = e.target;
    setFormData(prev => ({
      ...prev,
      [name]: value
    }));

    // Recalculate splits when amount changes
    if (name === 'amount') {
      const amount = parseFloat(value) || 0;
      if (formData.splitType === 'equal') {
        calculateEqualSplits(amount);
      } else if (formData.splitType === 'weight') {
        calculateWeightedSplits(amount);
      }
    }
  };

  const handleSplitTypeChange = (splitType) => {
    setFormData(prev => ({ ...prev, splitType }));
    const amount = parseFloat(formData.amount) || 0;
    
    if (splitType === 'equal') {
      calculateEqualSplits(amount);
    } else if (splitType === 'weight') {
      calculateWeightedSplits(amount);
    }
  };

  const calculateEqualSplits = (totalAmount) => {
    setSplits(prev => computeEqualSplits(prev, totalAmount));
  };

  const calculateWeightedSplits = (totalAmount, nextWeights = weights) => {
    setSplits(prev => computeWeightedSplits(prev, nextWeights, totalAmount));
  };

  const handleMemberToggle = (userId) => {
    const amount = parseFloat(formData.amount) || 0;
    setSplits(prev => {
      const toggled = prev.map(split =>
        split.userId === userId ? { ...split, included: !split.included } : split
      );
      return formData.splitType === 'equal' ? computeEqualSplits(toggled, amount) : toggled;
    });
  };

  const handleWeightChange = (userId, newWeight) => {
    const weight = Math.max(0, parseFloat(newWeight) || 0);
    const updatedWeights = weights.map(w =>
      w.userId === userId ? { ...w, weight } : w
    );
    setWeights(updatedWeights);

    if (formData.splitType === 'weight') {
      calculateWeightedSplits(parseFloat(formData.amount) || 0, updatedWeights);
    }
  };

  const handleSplitChange = (userId, amount) => {
    setSplits(prev => prev.map(split => 
      (split.userId === userId || split.user === userId)
        ? { ...split, amount: Math.max(0, parseFloat(amount) || 0) }
        : split
    ));
  };

  const handleReceiptsChange = (nextReceipts) => {
    setAttachedReceipts(nextReceipts);
    setReceiptsDirty(true);
    if (nextReceipts.length === 0) setReceiptWarning('');
  };

  const handleReceiptScanResult = (data, { mode }) => {
    const { itemized: nextItemized, formPatch, warning } = applyReceiptScanResult({
      data,
      mode,
      currentItemized: itemized,
      currentForm: formData,
      members: group?.members || [],
      preserveDate: true,
    });
    setItemized(nextItemized);
    if (formPatch.currency && formPatch.currency !== formData.currency) {
      setExchangeRateOverride(null);
    }
    setFormData(prev => ({ ...prev, ...formPatch }));
    setReceiptWarning(warning);
    setError('');
  };

  const leaveItemized = () => {
    setItemized(null);
    setReceiptWarning('');
    setFormData(prev => ({ ...prev, splitType: 'equal' }));
    calculateEqualSplits(parseFloat(formData.amount) || 0);
  };

  const validateSplits = () => {
    if (formData.splitType === 'itemized') {
      try {
        computeItemizedSplits({
          ...itemized, total: netOfRefund(formData.amount, itemized.taxRefund, formData.currency), currency: formData.currency
        });
        return true;
      } catch (err) {
        setError(err.message);
        return false;
      }
    }
    const totalSplits = splits.reduce((sum, split) => sum + split.amount, 0);
    const totalAmount = parseFloat(formData.amount) || 0;
    return Math.abs(totalAmount - totalSplits) < 0.01;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();

    if (scanning) {
      return;
    }

    if (pendingReceiptCount > 0) {
      setError('Please read or remove your pending receipt photo(s) before saving.');
      window.scrollTo?.({ top: 0, behavior: 'smooth' });
      return;
    }
    
    // Validate payer selection
    if (isMultiplePayers) {
      const activePayers = multiplePayers.filter(p => p.amount > 0);
      if (activePayers.length === 0) {
        setError('Please select at least one payer');
        return;
      }
    } else if (!formData.paidBy) {
      setError('Please select who paid for this expense');
      return;
    }
    
    if (!validateSplits()) {
      if (formData.splitType !== 'itemized') {
        setError('Split amounts must equal the total amount');
      }
      return;
    }

    setSubmitting(true);
    setError('');

    try {
      // Filter out splits with zero amounts
      const weightByUser = new Map(weights.map(w => [w.userId, w.weight]));
      const activeSplits = splits
        .filter(split => split.amount > 0)
        .map(split => formData.splitType === 'weight'
          ? { ...split, weight: weightByUser.get(split.userId) ?? split.weight ?? 1 }
          : split
        );
      
      const expenseData = {
        ...formData,
        amount: parseFloat(formData.amount),
        exchangeRateOverride:
          group?.targetCurrency && formData.currency !== group.targetCurrency
            ? exchangeRateOverride
            : null,
        splits: activeSplits
      };
      if (receiptsDirty) {
        expenseData.receipts = attachedReceipts;
        expenseData.receipt = attachedReceipts[0] || null;
      }
      if (formData.splitType === 'itemized' && itemized) {
        // The API derives the splits from the items; send the preview anyway
        expenseData.items = itemized.items;
        expenseData.adjustments = itemized.adjustments;
        // Amount in the form is before the tax refund; the expense is saved net of it
        expenseData.taxRefund = cleanTaxRefund(itemized.taxRefund);
        expenseData.amount = netOfRefund(formData.amount, itemized.taxRefund, formData.currency);
        expenseData.splits = computeItemizedSplits({
          ...itemized, total: expenseData.amount, currency: formData.currency
        }).splits;
      }

      // Handle multiple payers vs single payer
      if (isMultiplePayers) {
        const activePayers = multiplePayers.filter(p => p.amount > 0);
        console.log('Submitting multiple payers:', activePayers);
        expenseData.paidBy = activePayers;
        expenseData.isMultiplePayers = true;
      } else {
        console.log('Submitting single payer:', formData.paidBy);
        expenseData.paidBy = formData.paidBy;
        expenseData.isMultiplePayers = false;
      }
      
      console.log('Final expense data:', expenseData);
      await api.put(`/api/expenses/${expenseId}`, expenseData);

      navigate(`/groups/${groupId}/expenses/${expenseId}`);
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to update expense');
      setSubmitting(false);
    }
  };

  if (loading) {
    return <div className="loading">Loading...</div>;
  }

  if (error && !group) {
    return <div className="error-message">{error}</div>;
  }

  const totalSplits = splits.reduce((sum, split) => sum + split.amount, 0);
  const totalAmount = parseFloat(formData.amount) || 0;
  const isItemizedValid = () => {
    try {
      computeItemizedSplits({
        ...itemized, total: netOfRefund(totalAmount, itemized.taxRefund, formData.currency), currency: formData.currency
      });
      return true;
    } catch {
      return false;
    }
  };
  const isValid = formData.splitType === 'itemized' && itemized
    ? isItemizedValid()
    : Math.abs(totalAmount - totalSplits) < 0.01;

  return (
    <div className="edit-expense mobile-optimized">
      <div className="page-header">
        <h1>Edit Expense</h1>
        <button 
          type="button" 
          onClick={() => navigate(`/groups/${groupId}/expenses/${expenseId}`)}
          className="button secondary"
        >
          Cancel
        </button>
      </div>

      {error && <div className="error-message">{error}</div>}

      <form onSubmit={handleSubmit} className="expense-form">
        <ReceiptScanner
          key={`${expenseId}-${initialReceipts.map(r => r.key).join('|')}`}
          groupId={groupId}
          expenseId={expenseId}
          initialReceipts={initialReceipts}
          hasItems={formData.splitType === 'itemized' && Boolean(itemized)}
          scanning={scanning}
          onScanningChange={setScanning}
          onReceiptsChange={handleReceiptsChange}
          onPendingCountChange={setPendingReceiptCount}
          onScanResult={handleReceiptScanResult}
        />
        {receiptWarning && (
          <div className="receipt-scan-notice receipt-form-warning" role="status">
            {receiptWarning}
          </div>
        )}

        <div className="form-group">
          <label htmlFor="description">Name</label>
          <input
            type="text"
            id="description"
            name="description"
            value={formData.description}
            onChange={handleChange}
            required
            placeholder="What was this expense for?"
          />
        </div>

        <div className="form-row">
          <div className="form-group">
            <label htmlFor="amount">Amount</label>
            <input
              type="number"
              id="amount"
              name="amount"
              value={formData.amount}
              onChange={handleChange}
              required
              min="0"
              step="any"
              placeholder="0.00"
            />
          </div>

          <div className="form-group">
            <label htmlFor="date">Date</label>
            <input
              type="datetime-local"
              id="date"
              name="date"
              value={formData.date}
              onChange={handleChange}
              required
            />
          </div>
        </div>

        {/* Category Selector */}
        <div className="form-group">
          <label>Category *</label>
          <div 
            className="popup-trigger"
            onClick={() => setShowCategoryPopup(true)}
          >
            <span className="trigger-text">
              {formData.category || 'Select Category'}
            </span>
            <i className="fi fi-rr-angle-down"></i>
          </div>
        </div>

        {/* Project Selector */}
        <div className="form-group">
          <label>Project</label>
          <div 
            className="popup-trigger"
            onClick={() => setShowProjectPopup(true)}
          >
            <span className="trigger-text">
              {formData.project || 'Select Project (Optional)'}
            </span>
            <i className="fi fi-rr-angle-down"></i>
          </div>
        </div>

        {/* Currency Selector */}
        <div className="form-group">
          <label>Currency</label>
          <div 
            className="popup-trigger"
            onClick={() => setShowCurrencyPopup(true)}
          >
            <span className="trigger-text">
              {formatCurrencyTriggerLabel(formData.currency)}
            </span>
            <i className="fi fi-rr-angle-down"></i>
          </div>
        </div>

        <ExchangeRateField
          sourceCurrency={formData.currency}
          targetCurrency={group?.targetCurrency}
          date={formData.date}
          amount={formData.amount}
          override={exchangeRateOverride}
          onOverrideChange={setExchangeRateOverride}
        />

        {/* Paid By Selector */}
        <div className="form-group">
          <label>Paid By</label>
          <div 
            className="popup-trigger"
            onClick={() => setShowPaidByPopup(true)}
          >
            <span className="trigger-text">
              {isMultiplePayers ? 
                (() => {
                  const activePayers = multiplePayers.filter(p => p.included && p.amount > 0);
                  if (activePayers.length === 0) {
                    return 'Select multiple payers';
                  } else if (activePayers.length === 1) {
                    const member = group?.members?.find(m => m.user === activePayers[0].userId);
                    const isCurrentUser = member?.user === currentUser?.id;
                    const displayName = member?.userName || member?.user || 'Unknown';
                    return `${displayName}${isCurrentUser ? ' (You)' : ''}`;
                  } else {
                    const totalPaid = activePayers.reduce((sum, p) => sum + p.amount, 0);
                    return `${activePayers.length} people paid ${getCurrencySymbol(formData.currency)}${totalPaid.toFixed(2)}`;
                  }
                })()
                : formData.paidBy ? 
                  (() => {
                    const member = group?.members?.find(m => m.user === formData.paidBy);
                    const isCurrentUser = member?.user === currentUser?.id;
                    const displayName = member?.userName || member?.user || 'Unknown';
                    return `${displayName}${isCurrentUser ? ' (You)' : ''}`;
                  })()
                  : 'Select who paid'
              }
            </span>
            <i className="fi fi-rr-angle-down"></i>
          </div>
        </div>

        {/* Split Configuration */}
        {formData.splitType === 'itemized' && itemized ? (
          <div className="form-group">
            <label>Split by Item</label>
            <ReceiptItemsEditor
              members={group.members}
              value={itemized}
              total={parseFloat(formData.amount) || 0}
              currency={formData.currency}
              currentUserId={currentUser?.id}
              onChange={(next) => setItemized(prev => ({ ...prev, ...next }))}
            />
            <button type="button" className="receipt-switch" onClick={leaveItemized}>
              Split normally instead
            </button>
          </div>
        ) : (
        <div className="form-group">
          <label>Split Configuration</label>
          <div 
            className="popup-trigger split-config-trigger"
            onClick={() => setShowSplitConfigPopup(true)}
          >
            <div className="split-summary-preview">
              <div className="split-info">
                <div className="split-type-info">
                  <span className="split-type-label">
                    {formData.splitType === 'equal' ? '👥 Equal Split' :
                     formData.splitType === 'weight' ? '⚖️ Weight-based Split' :
                     '✏️ Custom Split'}
                  </span>
                </div>
                <div className="split-details-info">
                  <span className="split-count">
                    {formData.splitType === 'equal'
                      ? `${splits.filter(s => s.included).length} of ${splits.length} members`
                      : formData.splitType === 'weight'
                        ? `${weights.filter(w => w.weight > 0).length} of ${splits.length} members`
                        : `${splits.filter(s => s.amount > 0).length} of ${splits.length} members`
                    }
                  </span>
                </div>
              </div>
              <div className="split-validation">
                <span className={`validation-status ${isValid ? 'valid' : 'invalid'}`}>
                  {isValid ? '✓' : '⚠️'}
                </span>
              </div>
            </div>
            <i className="fi fi-rr-angle-down"></i>
          </div>
        </div>
        )}

        {/* Description */}
        <div className="form-group">
          <label htmlFor="notes">Description (Optional)</label>
          <textarea
            id="notes"
            name="notes"
            value={formData.notes}
            onChange={handleChange}
            placeholder="Add any additional description..."
            rows="3"
          />
        </div>

        {pendingReceiptCount > 0 && (
          <div className="receipt-pending-submit-hint" role="status">
            You have {pendingReceiptCount} unread receipt {pendingReceiptCount === 1 ? 'photo' : 'photos'} at the top. Read or remove {pendingReceiptCount === 1 ? 'it' : 'them'} before saving.
          </div>
        )}

        <div className="form-actions">
          <button 
            type="button" 
            onClick={() => navigate(`/groups/${groupId}/expenses/${expenseId}`)}
            className="button secondary"
          >
            Cancel
          </button>
          <button 
            type="submit" 
            disabled={submitting || scanning}
            className="button primary"
          >
            {submitting ? 'Updating...' : 'Update Expense'}
          </button>
        </div>
      </form>

      {/* Popups */}
      {showCategoryPopup && (
        <CategoryPopup
          isOpen={showCategoryPopup}
          selectedValue={formData.category}
          onSelect={(category) => {
            setFormData(prev => ({ ...prev, category }));
            setShowCategoryPopup(false);
          }}
          onClose={() => setShowCategoryPopup(false)}
        />
      )}

      {showProjectPopup && (
        <PopupSelector
          isOpen={showProjectPopup}
          title="Select Project"
          options={[
            { value: '', label: 'No Project' },
            { value: '生活開銷', label: '生活開銷' },
            { value: '玩樂', label: '玩樂' },
            { value: '家用', label: '家用' },
            { value: '家居裝潢', label: '家居裝潢' }
          ]}
          selectedValue={formData.project}
          onSelect={(project) => {
            setFormData(prev => ({ ...prev, project }));
            setShowProjectPopup(false);
          }}
          onClose={() => setShowProjectPopup(false)}
        />
      )}

      {showCurrencyPopup && (() => {
        const currencyMenu = getGroupedCurrencyOptions({
          currentCurrency: formData.currency,
          groupCurrencies: [
            ...(group?.usedCurrencies || []),
            ...(group?.targetCurrency ? [group.targetCurrency] : [])
          ]
        });
        return (
          <PopupSelector
            isOpen={showCurrencyPopup}
            title="Select Currency"
            defaultOptions={currencyMenu.primaryOptions}
            options={currencyMenu.allOptions}
            showAllLabel="More currencies"
            selectedValue={formData.currency}
            showSearch={true}
            searchPlaceholder="Search currency (e.g. HUF, EUR)..."
            getCustomOption={buildCustomCurrencyOption}
            onSelect={(currency) => {
              if (currency !== formData.currency) {
                setExchangeRateOverride(null);
              }
              setFormData(prev => ({ ...prev, currency }));
              setReceiptWarning('');
              setShowCurrencyPopup(false);
            }}
            onClose={() => setShowCurrencyPopup(false)}
          />
        );
      })()}

      {showPaidByPopup && (
        <PaidByPopup
          isOpen={showPaidByPopup}
          onClose={() => setShowPaidByPopup(false)}
          members={group?.members || []}
          currentUser={currentUser}
          selectedValue={formData.paidBy}
          onSelect={(payer) => {
            setFormData(prev => ({ ...prev, paidBy: payer }));
            setIsMultiplePayers(false);
          }}
          onMultiplePayers={() => {
            setShowMultiplePaidByPopup(true);
          }}
        />
      )}

      {showMultiplePaidByPopup && (
        <MultiplePaidByPopup
          isOpen={showMultiplePaidByPopup}
          onClose={() => setShowMultiplePaidByPopup(false)}
          members={group?.members || []}
          currentUser={currentUser}
          totalAmount={parseFloat(formData.amount) || 0}
          currency={formData.currency}
          initialPayers={multiplePayers}
          onSave={(updatedPayers) => {
            console.log('Multiple payers saved:', updatedPayers);
            setMultiplePayers(updatedPayers);
            setIsMultiplePayers(true);
            setFormData(prev => ({ ...prev, paidBy: null }));
            setShowMultiplePaidByPopup(false);
          }}
        />
      )}

      {showSplitConfigPopup && (
        <SplitConfigPopup
          isOpen={showSplitConfigPopup}
          onClose={() => setShowSplitConfigPopup(false)}
          splits={splits}
          weights={weights}
          group={group}
          formData={formData}
          onSplitChange={handleSplitChange}
          onMemberToggle={handleMemberToggle}
          onWeightChange={handleWeightChange}
          onSplitTypeChange={(splitType) => {
            handleSplitTypeChange(splitType);
          }}
          totalAmount={parseFloat(formData.amount) || 0}
          totalSplits={splits.reduce((sum, split) => sum + split.amount, 0)}
          isValid={Math.abs((parseFloat(formData.amount) || 0) - splits.reduce((sum, split) => sum + split.amount, 0)) < 0.01}
        />
      )}
    </div>
  );
};

export default EditExpense;
