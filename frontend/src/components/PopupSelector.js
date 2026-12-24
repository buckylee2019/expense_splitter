import React from 'react';

const PopupSelector = ({ 
  isOpen, 
  onClose, 
  title, 
  options, 
  defaultOptions = null,
  showAllLabel = 'Show all options',
  selectedValue, 
  onSelect, 
  displayKey = 'label',
  valueKey = 'value',
  showSearch = false,
  searchPlaceholder = 'Search...',
  getCustomOption = null
}) => {
  const [searchTerm, setSearchTerm] = React.useState('');
  const [showAll, setShowAll] = React.useState(false);

  React.useEffect(() => {
    if (!isOpen) {
      setSearchTerm('');
      setShowAll(false);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const trimmedSearch = searchTerm.trim().toLowerCase();
  const isCollapsed = Boolean(defaultOptions && !trimmedSearch && !showAll);
  const baseOptions = isCollapsed ? defaultOptions : options;

  const filteredOptions = showSearch && trimmedSearch
    ? options.filter(option => {
        const displayText = String(typeof option === 'object' ? option[displayKey] : option).toLowerCase();
        const optionValue = String(typeof option === 'object' ? option[valueKey] : option).toLowerCase();
        return displayText.includes(trimmedSearch) || optionValue.includes(trimmedSearch);
      })
    : baseOptions;

  const customOption = showSearch && getCustomOption
    ? getCustomOption(searchTerm, options)
    : null;
  const displayOptions = customOption ? [...filteredOptions, customOption] : filteredOptions;
  const hiddenCount = isCollapsed ? Math.max(0, options.length - defaultOptions.length) : 0;

  const handleSelect = (option) => {
    const value = typeof option === 'object' ? option[valueKey] : option;
    setSearchTerm('');
    setShowAll(false);
    onSelect(value);
    onClose();
  };

  const handleBackdropClick = (e) => {
    if (e.target === e.currentTarget) {
      onClose();
    }
  };

  return (
    <div className="popup-overlay" onClick={handleBackdropClick}>
      <div className="popup-selector">
        <div className="popup-header">
          <h3>{title}</h3>
          <button type="button" className="popup-close" onClick={onClose}>
            <i className="fi fi-rr-cross"></i>
          </button>
        </div>
        
        {showSearch && (
          <div className="popup-search">
            <input
              type="text"
              placeholder={searchPlaceholder}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="search-input"
            />
          </div>
        )}
        
        <div className="popup-options">
          {displayOptions.map((option, index) => {
            const displayText = typeof option === 'object' ? option[displayKey] : option;
            const optionValue = typeof option === 'object' ? option[valueKey] : option;
            const isSelected = optionValue === selectedValue;
            
            return (
              <div
                key={optionValue === '' ? '__empty__' : (optionValue || index)}
                className={`popup-option ${isSelected ? 'selected' : ''}`}
                onClick={() => handleSelect(option)}
              >
                <span className="option-text">{displayText}</span>
                {isSelected && <i className="fi fi-rr-check"></i>}
              </div>
            );
          })}
          {hiddenCount > 0 && (
            <button
              type="button"
              className="popup-option popup-show-more"
              onClick={() => setShowAll(true)}
            >
              <span className="option-text">{showAllLabel} (+{hiddenCount})</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default PopupSelector;
