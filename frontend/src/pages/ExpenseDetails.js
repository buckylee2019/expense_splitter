import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import api from '../services/api';
import UserPhoto from '../components/UserPhoto';
import ReceiptLightbox from '../components/ReceiptLightbox';
import { parseCategoryString, getCategoryIcon, getCategoryColor } from '../data/expenseCategories';
import { computeItemizedSplits } from '../utils/itemizedSplit';
import { getExpenseReceipts, receiptPhotoEndpoint } from '../utils/imageUtils';
import '../styles/receipt.css';

// Each item's share of the tax refund, for display ([] when there's no refund)
const itemRefunds = (expense) => {
  if (!(expense?.taxRefund?.received > 0)) return [];
  try {
    return computeItemizedSplits({
      items: expense.items,
      adjustments: expense.adjustments || [],
      taxRefund: expense.taxRefund,
      total: expense.amount,
      currency: expense.currency
    }).refund.items;
  } catch {
    return [];
  }
};

const ExpenseDetails = () => {
  const { groupId, expenseId } = useParams();
  const navigate = useNavigate();
  const [expense, setExpense] = useState(null);
  const [group, setGroup] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [currentUser, setCurrentUser] = useState(null);
  const [receiptPhotos, setReceiptPhotos] = useState({});
  const [photosExpanded, setPhotosExpanded] = useState(false);
  const [lightbox, setLightbox] = useState(null);
  const closeLightbox = useCallback(() => setLightbox(null), []);
  const objectUrlsRef = useRef(new Set());
  const loadingIndicesRef = useRef(new Set());
  const activeExpenseIdRef = useRef(expenseId);
  const refunds = useMemo(() => itemRefunds(expense), [expense]);
  const receipts = useMemo(() => getExpenseReceipts(expense), [expense]);

  useEffect(() => {
    const fetchExpenseDetails = async () => {
      try {
        setLoading(true);
        
        const [userRes, groupRes, expenseRes] = await Promise.all([
          api.get('/api/users/profile'),
          api.get(`/api/groups/${groupId}`),
          api.get(`/api/expenses/${expenseId}`)
        ]);

        setCurrentUser(userRes.data);
        setGroup(groupRes.data);
        setExpense(expenseRes.data);
        setError('');
      } catch (err) {
        setError('Failed to load expense details');
        console.error('Expense details fetch error:', err);
      } finally {
        setLoading(false);
      }
    };

    fetchExpenseDetails();
  }, [groupId, expenseId]);

  // Release all photo object URLs when switching expenses or leaving the page
  useEffect(() => {
    activeExpenseIdRef.current = expenseId;
    loadingIndicesRef.current.clear();
    const urls = objectUrlsRef.current;
    urls.forEach(url => URL.revokeObjectURL(url));
    urls.clear();
    setReceiptPhotos({});
    setPhotosExpanded(false);
    setLightbox(null);
    return () => {
      activeExpenseIdRef.current = null;
      urls.forEach(url => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, [expenseId]);

  // Receipt endpoints need the auth header, so fetch each photo as a blob
  const loadReceiptPhoto = async (index, totalCount) => {
    const targetExpenseId = expenseId;
    const requestKey = `${targetExpenseId}:${index}`;
    if (loadingIndicesRef.current.has(requestKey)) return;
    loadingIndicesRef.current.add(requestKey);
    setReceiptPhotos(prev => ({
      ...prev,
      [index]: { ...(prev[index] || {}), loading: true, error: '' },
    }));
    try {
      const res = await api.get(receiptPhotoEndpoint(targetExpenseId, index, totalCount), {
        responseType: 'blob',
      });
      const url = URL.createObjectURL(res.data);
      if (activeExpenseIdRef.current !== targetExpenseId) {
        URL.revokeObjectURL(url);
        return;
      }
      objectUrlsRef.current.add(url);
      setReceiptPhotos(prev => ({
        ...prev,
        [index]: { url, loading: false, error: '' },
      }));
    } catch {
      if (activeExpenseIdRef.current !== targetExpenseId) return;
      setReceiptPhotos(prev => ({
        ...prev,
        [index]: { ...(prev[index] || {}), loading: false, error: 'Could not load the receipt photo' },
      }));
    } finally {
      loadingIndicesRef.current.delete(requestKey);
    }
  };

  const toggleReceiptPhotos = () => {
    if (photosExpanded) {
      setPhotosExpanded(false);
      return;
    }
    setPhotosExpanded(true);
    receipts.forEach((_, index) => {
      const state = receiptPhotos[index];
      if (!state?.url && !state?.loading) {
        loadReceiptPhoto(index, receipts.length);
      }
    });
  };

  const memberName = (userId) => {
    const member = group?.members?.find(m => m.user === userId);
    const name = member?.userName || 'Former member';
    return userId === currentUser?.id ? `${name} (You)` : name;
  };

  const handleDeleteExpense = async () => {
    if (!window.confirm('Are you sure you want to delete this expense?')) {
      return;
    }

    try {
      await api.delete(`/api/expenses/${expenseId}`);
      navigate(`/groups/${groupId}`);
    } catch (err) {
      setError('Failed to delete expense: ' + (err.response?.data?.error || err.message));
    }
  };

  if (loading) {
    return <div className="loading">Loading expense details...</div>;
  }

  if (error) {
    return <div className="error-message">{error}</div>;
  }

  if (!expense || !group) {
    return <div className="error-message">Expense not found</div>;
  }

  return (
    <div className="expense-details-page">
      <div className="page-header">
        <div className="breadcrumb">
          <Link to="/groups">Groups</Link>
          <span> / </span>
          <Link to={`/groups/${groupId}`}>{group.name}</Link>
        </div>
        
        <h1 className="expense-name">{expense.description}</h1>
      </div>
      
      <div className="header-actions">
        <Link to={`/groups/${groupId}`} className="button secondary">
          ← Back to Group
        </Link>
        {currentUser && (
          <>
            <Link 
              to={`/groups/${groupId}/expenses/${expenseId}/edit`}
              className="button primary"
              title="Edit expense"
            >
              <i className="fi fi-rr-edit"></i>
              <span className="hide-mobile">Edit</span>
            </Link>
            {/* Any group member can delete (matches the backend). The old
                payer-only check also never matched multi-payer expenses. */}
            <button 
              onClick={handleDeleteExpense}
              className="button danger"
              title="Delete expense"
            >
              <i className="fi fi-rr-trash"></i>
              <span className="hide-mobile">Delete</span>
            </button>
          </>
        )}
      </div>

      <div className="expense-details-content">
        <div className="expense-main-info card">
          <div className="expense-amount">
            <span className="currency">{expense.currency}</span>
            <span className="amount">{expense.amount.toFixed(2)}</span>
          </div>
          {expense.conversion && (
            <div className="expense-conversion-banner">
              ≈ {expense.conversion.targetCurrency} {expense.conversion.amount.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}
              {' '}
              <span className="conversion-rate-note">
                (1 {expense.currency} = {expense.conversion.rate} {expense.conversion.targetCurrency}
                {expense.conversion.isCustom ? ' • Custom rate' : ` • ${expense.conversion.date} rate`})
              </span>
            </div>
          )}
          
          <div className="expense-meta">
            <div className="meta-item">
              <strong>Category:</strong> 
              <span className="category-display">
                {expense.category ? (
                  <>
                    <span className="category-icon">
                      {getCategoryIcon(parseCategoryString(expense.category).category)}
                    </span>
                    <span 
                      className="category-text"
                      style={{ color: getCategoryColor(parseCategoryString(expense.category).category) }}
                    >
                      {expense.category}
                    </span>
                  </>
                ) : (
                  <span className="category-text">未分類</span>
                )}
              </span>
            </div>
            {expense.project && (
              <div className="meta-item">
                <strong>Project:</strong> 
                <span className="project-display">📁 {expense.project}</span>
              </div>
            )}
            {expense.notes && (
              <div className="meta-item">
                <strong>Description:</strong> 
                <span className="description-text">{expense.notes}</span>
              </div>
            )}
            <div className="meta-item">
              <strong>Date:</strong> {new Date(expense.date).toLocaleDateString()}
            </div>
            <div className="meta-item">
              <strong>Split type:</strong> {expense.splitType === 'itemized' ? 'By item' : (expense.splitType || 'Equal')}
            </div>
            <div className="meta-item">
              <strong>Created:</strong> {new Date(expense.createdAt).toLocaleString()}
            </div>
          </div>
        </div>


        <div className="splits-details card">
          <h2>Split Breakdown</h2>
          <div className="splits-tree">
            {(() => {
              const payerGroups = {};
              
              // Identify payers and get their info from group members
              if (expense.isMultiplePayers && Array.isArray(expense.paidBy)) {
                expense.paidBy.forEach(payer => {
                  const member = group?.members?.find(m => m.id === payer.userId);
                  if (member) {
                    payerGroups[payer.userId] = {
                      name: member.name,
                      paid: payer.amount,
                      avatarUrl: member.avatarUrl,
                      avatar: member.avatar,
                      owes: []
                    };
                  }
                });
              } else {
                const member = group?.members?.find(m => m.id === expense.paidBy);
                if (member) {
                  payerGroups[expense.paidBy] = {
                    name: member.name,
                    paid: expense.amount,
                    avatarUrl: member.avatarUrl,
                    avatar: member.avatar,
                    owes: []
                  };
                }
              }
              
              // Add splits to owes list
              expense.splits.forEach(split => {
                Object.keys(payerGroups).forEach(payerId => {
                  payerGroups[payerId].owes.push({
                    name: split.userName,
                    amount: split.amount,
                    avatarUrl: split.userAvatarUrl,
                    avatar: split.userAvatar,
                    isCurrentUser: split.userName === currentUser?.name
                  });
                });
              });
              
              return Object.values(payerGroups).map((payer, idx) => (
                <div key={idx} className="tree-group">
                  <div className="tree-root">
                    <UserPhoto 
                      user={{
                        name: payer.name,
                        avatarUrl: payer.avatarUrl,
                        avatar: payer.avatar
                      }} 
                      size="medium" 
                    />
                    <span className="tree-root-text">{payer.name} paid {expense.currency || 'TWD'} {payer.paid.toFixed(2)}</span>
                  </div>
                  {payer.owes.length > 0 ? (
                    payer.owes.map((ower, oIdx) => (
                      <div key={oIdx} className={`tree-branch ${oIdx === payer.owes.length - 1 ? 'last' : ''}`}>
                        <span className="tree-line"></span>
                        <UserPhoto 
                          user={{
                            name: ower.name,
                            avatarUrl: ower.avatarUrl,
                            avatar: ower.avatar
                          }} 
                          size="small" 
                        />
                        <span className={ower.isCurrentUser ? 'tree-text highlight' : 'tree-text'}>
                          {ower.isCurrentUser ? 'You owe' : `${ower.name} owes`} {expense.currency || 'TWD'} {ower.amount.toFixed(2)}
                        </span>
                      </div>
                    ))
                  ) : (
                    <div className="tree-branch last">
                      <span className="tree-line"></span>
                      <span className="tree-text">No splits</span>
                    </div>
                  )}
                </div>
              ));
            })()}
          </div>
          
          <div className="split-summary">
            <div className="summary-item">
              <strong>Total Amount: {expense.currency} {expense.amount.toFixed(2)}</strong>
            </div>
            <div className="summary-item">
              Split among {expense.splits.length} member{expense.splits.length !== 1 ? 's' : ''}
            </div>
          </div>
        </div>

        {(expense.items?.length > 0 || receipts.length > 0) && (
          <div className="expense-notes card">
            <h3>{expense.items?.length > 0 ? 'Receipt Items' : (receipts.length === 1 ? 'Receipt' : 'Receipts')}</h3>
            {expense.items?.length > 0 && (
              <div className="receipt-details-items">
                {expense.items.map((item, index) => {
                  const everyone = group?.members?.length > 0 &&
                    group.members.every(m => item.assignees.includes(m.user));
                  return (
                    <div key={index} className="receipt-details-item">
                      <div>
                        {item.name}
                        {item.originalName && <span className="receipt-original-inline"> · {item.originalName}</span>}
                        <small>{everyone ? 'Everyone' : item.assignees.map(memberName).join(', ')}</small>
                      </div>
                      <div className="receipt-details-amount">
                        {expense.currency} {Number(item.amount).toLocaleString()}
                        {refunds[index] > 0 && <small>Refund −{Number(refunds[index]).toLocaleString()}</small>}
                      </div>
                    </div>
                  );
                })}
                {(expense.adjustments || []).map((adj, index) => (
                  <div key={`adj-${index}`} className="receipt-details-item">
                    <div>
                      {adj.label || 'Adjustment'}
                      {adj.originalLabel && <span className="receipt-original-inline"> · {adj.originalLabel}</span>}
                      <small>Shared in proportion to items</small>
                    </div>
                    <span>{expense.currency} {Number(adj.amount).toLocaleString()}</span>
                  </div>
                ))}
                {expense.taxRefund?.received > 0 && (
                  <div className="receipt-details-item">
                    <div>
                      Tax refund
                      <small>Comes off the items it was paid on</small>
                    </div>
                    <span>{expense.currency} −{Number(expense.taxRefund.received).toLocaleString()}</span>
                  </div>
                )}
              </div>
            )}
            {receipts.length > 0 && (
              <div className="receipt-photos-section">
                <button
                  type="button"
                  className="receipt-switch"
                  aria-expanded={photosExpanded}
                  onClick={toggleReceiptPhotos}
                >
                  {photosExpanded
                    ? (receipts.length === 1 ? 'Hide receipt photo' : `Hide ${receipts.length} receipt photos`)
                    : (receipts.length === 1 ? 'Show receipt photo' : `Show ${receipts.length} receipt photos`)}
                </button>
                {photosExpanded && (
                  <div className={`receipt-photo-gallery ${receipts.length > 1 ? 'multiple' : ''}`}>
                    {receipts.map((entry, index) => {
                      const state = receiptPhotos[index] || {};
                      const label = receipts.length > 1
                        ? `Receipt ${index + 1} of ${receipts.length}`
                        : 'Receipt';
                      return (
                        <figure key={entry.key || index} className="receipt-photo-card">
                          {state.url ? (
                            <button
                              type="button"
                              className="receipt-photo-trigger"
                              onClick={() => setLightbox({ src: state.url, caption: label })}
                              aria-label={`Enlarge ${label}`}
                            >
                              <img className="receipt-photo" src={state.url} alt={label} decoding="async" />
                            </button>
                          ) : state.error ? (
                            <div className="receipt-photo-error">
                              <p className="receipt-item-warning">{state.error}</p>
                              <button
                                type="button"
                                className="receipt-switch"
                                onClick={() => loadReceiptPhoto(index, receipts.length)}
                              >
                                Retry
                              </button>
                            </div>
                          ) : (
                            <div className="receipt-photo-loading">Loading photo…</div>
                          )}
                          {receipts.length > 1 && (
                            <figcaption className="receipt-photo-caption">{label}</figcaption>
                          )}
                        </figure>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
            <ReceiptLightbox
              src={lightbox?.src}
              alt={lightbox?.caption}
              caption={lightbox?.caption}
              onClose={closeLightbox}
            />
          </div>
        )}

        {expense.notes && (
          <div className="expense-notes card">
            <h3>Notes</h3>
            <p>{expense.notes}</p>
          </div>
        )}
      </div>
    </div>
  );
};

export default ExpenseDetails;
// Ensuring we have the edit button fix
