import React, { useState, useEffect } from 'react';
import UserPhoto from './UserPhoto';

const SplitConfigPopup = ({ 
  isOpen, 
  onClose, 
  splits, 
  weights, 
  group, 
  formData, 
  onSplitChange, 
  onMemberToggle, 
  onWeightChange,
  onSplitTypeChange,
  totalAmount,
  totalSplits,
  isValid
}) => {
  const [activeTab, setActiveTab] = useState(formData.splitType);

  useEffect(() => {
    if (isOpen && ['equal', 'weight', 'custom'].includes(formData.splitType)) {
      setActiveTab(formData.splitType);
    }
  }, [isOpen, formData.splitType]);

  if (!isOpen) return null;

  const handleBackdropClick = (e) => {
    if (e.target === e.currentTarget) {
      onClose();
    }
  };

  const handleTabChange = (splitType) => {
    setActiveTab(splitType);
    onSplitTypeChange(splitType);
  };

  const splitTypes = [
    {
      value: 'equal',
      label: 'Equal',
      icon: '👥',
      description: 'Split equally among selected members'
    },
    {
      value: 'weight',
      label: 'Weight',
      icon: '⚖️',
      description: 'Split based on custom weights'
    },
    {
      value: 'custom',
      label: 'Custom',
      icon: '✏️',
      description: 'Manually set each person\'s amount'
    }
  ];

  const totalWeight = weights.reduce((sum, w) => sum + (Number(w.weight) || 0), 0);

  return (
    <div className="popup-overlay" onClick={handleBackdropClick}>
      <div className="popup-selector split-config-popup">
        <div className="popup-header">
          <div className="header-left">
            <h3>Split Configuration</h3>
          </div>
          <button type="button" className="popup-close" onClick={onClose}>
            <i className="fi fi-rr-cross"></i>
          </button>
        </div>
        
        {/* Split Type Tabs */}
        <div className="split-tabs">
          {splitTypes.map((type) => (
            <button
              type="button"
              key={type.value}
              className={`split-tab ${activeTab === type.value ? 'active' : ''}`}
              onClick={() => handleTabChange(type.value)}
            >
              <span className="tab-icon">{type.icon}</span>
              <span className="tab-label">{type.label}</span>
            </button>
          ))}
        </div>

        {/* Active Tab Description */}
        <div className="split-description-section">
          <p className="split-description-text">
            {splitTypes.find(type => type.value === activeTab)?.description}
          </p>
        </div>
        
        <div className="popup-content split-details-content">
          {/* Equal Split Controls */}
          {activeTab === 'equal' && (
            <div className="equal-split-controls">
              {splits.some(s => s.included) ? (
                <button
                  type="button"
                  className="deselect-all-btn"
                  onClick={() => {
                    splits.forEach(split => {
                      if (split.included) {
                        onMemberToggle(split.userId);
                      }
                    });
                  }}
                >
                  <i className="fi fi-rr-square"></i>
                  Deselect All
                </button>
              ) : (
                <button
                  type="button"
                  className="deselect-all-btn"
                  onClick={() => {
                    splits.forEach(split => {
                      if (!split.included) {
                        onMemberToggle(split.userId);
                      }
                    });
                  }}
                >
                  <i className="fi fi-rr-checkbox"></i>
                  Select All
                </button>
              )}
            </div>
          )}
          
          <div className="splits-list">
            {splits.map((split, index) => {
              const member = group.members.find(m => m.user === split.userId);
              const memberName = member ? member.userName || member.user : `Member ${index + 1}`;
              const weightObj = weights.find(w => w.userId === split.userId);
              const weight = weightObj?.weight !== undefined ? weightObj.weight : 1;
              const isExcluded = (activeTab === 'equal' && !split.included) || (activeTab === 'weight' && weight <= 0);
              const pct = totalWeight > 0 ? ((weight / totalWeight) * 100).toFixed(1) : '0.0';
              
              return (
                <div key={split.userId} className={`split-item ${isExcluded ? 'excluded' : ''}`}>
                  {activeTab === 'equal' ? (
                    // Enhanced equal split layout with right-aligned toggle
                    <div className="equal-split-layout">
                      <div className="equal-split-left">
                        <div className="member-profile">
                          <UserPhoto 
                            user={{ 
                              id: split.userId, 
                              name: memberName,
                              avatarUrl: member?.avatarUrl,
                              avatar: member?.avatar
                            }} 
                            size="medium"
                          />
                        </div>
                        <div className="member-details">
                          <span className="member-name">
                            {memberName}
                          </span>
                          <span className="member-amount">
                            {split.amount.toFixed(2)}
                          </span>
                        </div>
                      </div>
                      <div className="equal-split-right">
                        <div className="member-toggle">
                          <label className="toggle-switch">
                            <input
                              type="checkbox"
                              checked={split.included}
                              onChange={() => onMemberToggle(split.userId)}
                            />
                            <span className="toggle-slider"></span>
                          </label>
                        </div>
                      </div>
                    </div>
                  ) : (
                    // Enhanced layout for weight and custom splits with profile photo
                    <div className="split-item-body">
                      <div className="member-row-layout">
                        <div className="member-profile">
                          <UserPhoto 
                            user={{ 
                              id: split.userId, 
                              name: memberName,
                              avatarUrl: member?.avatarUrl,
                              avatar: member?.avatar
                            }} 
                            size="medium"
                          />
                        </div>
                        <div className="member-content">
                          <div className="member-info-row">
                            <div className="member-details-compact">
                              <span className="member-name">
                                {memberName}
                              </span>
                              {activeTab === 'weight' && (
                                <span className="weight-shares-info">
                                  {weight} share{weight !== 1 ? 's' : ''} ({pct}%)
                                </span>
                              )}
                            </div>
                            <div className="amount-display">
                              {activeTab === 'custom' ? (
                                <div className="amount-input-container">
                                  <input
                                    type="number"
                                    value={split.amount}
                                    onChange={(e) => onSplitChange(split.userId, e.target.value)}
                                    min="0"
                                    step="0.01"
                                    className="amount-input"
                                    placeholder="0.00"
                                  />
                                </div>
                              ) : (
                                <span className="calculated-amount">
                                  {split.amount.toFixed(2)}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>

                      {activeTab === 'weight' && (
                        <div className="weight-controls-inline">
                          <span className="weight-label">Adjust shares</span>
                          <div className="weight-controls-compact">
                            <button
                              type="button"
                              className="weight-btn weight-decrease"
                              disabled={weight <= 0}
                              aria-label={`Decrease shares for ${memberName}`}
                              onClick={() => onWeightChange(split.userId, Math.max(0, weight - 0.5))}
                            >
                              <i className="fi fi-rr-minus"></i>
                            </button>
                            <div className="weight-display-compact">
                              <input
                                type="number"
                                value={weight}
                                aria-label={`Shares for ${memberName}`}
                                onChange={(e) => onWeightChange(split.userId, parseFloat(e.target.value) || 0)}
                                min="0"
                                step="0.5"
                                className="weight-input-compact"
                              />
                            </div>
                            <button
                              type="button"
                              className="weight-btn weight-increase"
                              aria-label={`Increase shares for ${memberName}`}
                              onClick={() => onWeightChange(split.userId, weight + 0.5)}
                            >
                              <i className="fi fi-rr-plus"></i>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          
          <div className="split-summary">
            <div className="summary-row">
              <span className="summary-label">Total Amount:</span>
              <span className="summary-value">{formData.currency} {totalAmount.toFixed(2)}</span>
            </div>
            <div className="summary-row">
              <span className="summary-label">Split Total:</span>
              <span className="summary-value">{formData.currency} {totalSplits.toFixed(2)}</span>
            </div>
            {activeTab === 'weight' && (
              <div className="summary-row">
                <span className="summary-label">Total Shares:</span>
                <span className="summary-value">{weights.reduce((sum, w) => sum + w.weight, 0)} shares</span>
              </div>
            )}
            {activeTab === 'custom' && (
              <div className="summary-row">
                <span className="summary-label">Remaining:</span>
                <span className={`summary-value ${totalAmount - totalSplits >= 0 ? 'positive' : 'negative'}`}>
                  {formData.currency} {(totalAmount - totalSplits).toFixed(2)}
                </span>
              </div>
            )}
            {!isValid && (
              <div className="validation-error">
                <i className="fi fi-rr-exclamation-triangle"></i>
                <span>Splits don't match total amount!</span>
              </div>
            )}
          </div>
        </div>

        <div className="popup-actions">
          <button
            type="button"
            onClick={onClose}
            className="button primary full-width"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};

export default SplitConfigPopup;
