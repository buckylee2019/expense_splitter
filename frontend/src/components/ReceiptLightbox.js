import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

// Rendered via portal onto document.body so parent transforms (e.g. .card:hover)
// cannot trap position: fixed or push the overlay behind the sticky navbar.
const ReceiptLightbox = ({ src, alt, caption, onClose }) => {
  const closeBtnRef = useRef(null);

  useEffect(() => {
    if (!src) return undefined;
    const previouslyFocused = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeBtnRef.current?.focus();

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'Tab') {
        // Only the close button is interactive inside the lightbox
        e.preventDefault();
        closeBtnRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
      if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
        previouslyFocused.focus();
      }
    };
  }, [src, onClose]);

  if (!src) return null;

  return createPortal(
    <div
      className="receipt-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={caption || alt || 'Receipt preview'}
      onClick={onClose}
    >
      <div className="receipt-lightbox-content" onClick={(e) => e.stopPropagation()}>
        <div className="receipt-lightbox-bar">
          <span className="receipt-lightbox-caption">{caption || alt}</span>
          <button
            ref={closeBtnRef}
            type="button"
            className="receipt-lightbox-close"
            onClick={onClose}
            aria-label="Close receipt preview"
          >
            <i className="fi fi-rr-cross" aria-hidden="true"></i>
          </button>
        </div>
        <img className="receipt-lightbox-image" src={src} alt={alt || 'Receipt'} />
      </div>
    </div>,
    document.body
  );
};

export default ReceiptLightbox;
