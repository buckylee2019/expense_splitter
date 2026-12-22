import React, { useState, useRef, useEffect, useCallback } from 'react';
import api from '../services/api';
import ReceiptLightbox from './ReceiptLightbox';
import {
  MAX_RECEIPT_IMAGES,
  MAX_RAW_RECEIPT_BYTES,
  compressReceiptImage,
  receiptPhotoEndpoint,
} from '../utils/imageUtils';
import '../styles/receipt.css';

const EMPTY_RECEIPTS = [];
let nextPhotoId = 1;

const createSavedPhotoEntry = (receipt, savedIndex, initialCount) => ({
  id: `saved-${nextPhotoId++}`,
  receipt,
  file: null,
  previewUrl: null,
  loadingPreview: false,
  previewError: false,
  savedIndex,
  initialCount,
});

const readSavedLanguage = () => {
  try {
    return localStorage.getItem('receiptItemLanguage') || 'original';
  } catch {
    return 'original';
  }
};

// Supports capturing photos with the rear camera (one at a time) AND uploading
// one or more photos from the device photo library / files (no `capture` attr),
// staging thumbnails before reading all pages together or appending new ones.
const ReceiptScanner = ({
  groupId,
  expenseId,
  initialReceipts = EMPTY_RECEIPTS,
  hasItems = false,
  scanning = false,
  onScanningChange,
  onReceiptsChange,
  onPendingCountChange,
  onScanResult,
}) => {
  const [photos, setPhotos] = useState(() =>
    initialReceipts.map((receipt, idx) => createSavedPhotoEntry(receipt, idx, initialReceipts.length))
  );
  const [statusMessage, setStatusMessage] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [lightbox, setLightbox] = useState(null);
  const closeLightbox = useCallback(() => setLightbox(null), []);
  const [itemLanguage, setItemLanguage] = useState(readSavedLanguage);

  const cameraInputRef = useRef(null);
  const uploadInputRef = useRef(null);
  const photosRef = useRef(photos);
  photosRef.current = photos;
  // Synchronous guards so rapid double-taps before React re-renders cannot trigger duplicate work
  const scanningRef = useRef(false);
  const loadingPreviewIdsRef = useRef(new Set());
  const onScanningChangeRef = useRef(onScanningChange);
  onScanningChangeRef.current = onScanningChange;
  const onReceiptsChangeRef = useRef(onReceiptsChange);
  onReceiptsChangeRef.current = onReceiptsChange;
  const onPendingCountChangeRef = useRef(onPendingCountChange);
  onPendingCountChangeRef.current = onPendingCountChange;
  const onScanResultRef = useRef(onScanResult);
  onScanResultRef.current = onScanResult;
  const objectUrlsRef = useRef(new Set());
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    const urls = objectUrlsRef.current;
    return () => {
      mountedRef.current = false;
      if (scanningRef.current) {
        scanningRef.current = false;
        onScanningChangeRef.current?.(false);
      }
      urls.forEach(url => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, []);

  const registerUrl = (url) => {
    objectUrlsRef.current.add(url);
    return url;
  };

  const revokeUrl = (url) => {
    if (!url || !objectUrlsRef.current.has(url)) return;
    URL.revokeObjectURL(url);
    objectUrlsRef.current.delete(url);
  };

  const commitPhotos = (nextPhotos, { notifyReceipts = false } = {}) => {
    photosRef.current = nextPhotos;
    setPhotos(nextPhotos);
    const pendingCount = nextPhotos.filter(p => !p.receipt).length;
    onPendingCountChangeRef.current?.(pendingCount);
    if (notifyReceipts) {
      onReceiptsChangeRef.current?.(nextPhotos.filter(p => p.receipt).map(p => p.receipt));
    }
  };

  const changeItemLanguage = (value) => {
    setItemLanguage(value);
    try {
      localStorage.setItem('receiptItemLanguage', value);
    } catch {
      // storage unavailable (e.g. private mode): keep the choice for this visit only
    }
  };

  const handleFilesSelected = (e) => {
    const selected = Array.from(e.target.files || []);
    e.target.value = ''; // allow re-selecting the same photo
    if (selected.length === 0 || scanning || scanningRef.current) return;

    const current = photosRef.current;
    const remainingSlots = MAX_RECEIPT_IMAGES - current.length;
    if (remainingSlots <= 0) {
      setNotice(`You can attach up to ${MAX_RECEIPT_IMAGES} receipt photos per expense.`);
      return;
    }

    const accepted = [];
    const skippedReasons = [];
    for (const file of selected) {
      if (file.type && !file.type.startsWith('image/')) {
        skippedReasons.push(`${file.name || 'file'} (not an image)`);
        continue;
      }
      if (file.size === 0) {
        skippedReasons.push(`${file.name || 'file'} (empty)`);
        continue;
      }
      if (file.size > MAX_RAW_RECEIPT_BYTES) {
        skippedReasons.push(`${file.name || 'file'} (over 25MB)`);
        continue;
      }
      if (accepted.length >= remainingSlots) {
        skippedReasons.push('limit');
        break;
      }
      accepted.push({
        id: `local-${nextPhotoId++}`,
        receipt: null,
        file,
        previewUrl: registerUrl(URL.createObjectURL(file)),
        loadingPreview: false,
        previewError: false,
        savedIndex: null,
        initialCount: 0,
      });
    }

    const messages = [];
    if (skippedReasons.includes('limit')) {
      messages.push(`You can attach up to ${MAX_RECEIPT_IMAGES} receipt photos per expense. Extra photos were skipped.`);
    }
    const fileErrors = skippedReasons.filter(r => r !== 'limit');
    if (fileErrors.length > 0) {
      messages.push(`Skipped unsupported file(s): ${fileErrors.join(', ')}`);
    }

    setError('');
    setNotice(messages.join(' '));
    if (accepted.length > 0) {
      commitPhotos([...current, ...accepted]);
    }
  };

  const handleRemovePhoto = (photoId) => {
    if (scanning || scanningRef.current) return;
    const current = photosRef.current;
    const target = current.find(p => p.id === photoId);
    if (!target) return;

    if (target.previewUrl) {
      setLightbox(prev => (prev?.src === target.previewUrl ? null : prev));
    }
    revokeUrl(target.previewUrl);
    const next = current.filter(p => p.id !== photoId);
    const wasSaved = Boolean(target.receipt);
    commitPhotos(next, { notifyReceipts: wasSaved });
    setError('');
    if (wasSaved && hasItems && next.length > 0) {
      setNotice('Photo removed. Tap Re-read all to update items from the remaining photos, or edit them below.');
    } else if (wasSaved && next.length === 0) {
      setNotice('All receipt photos removed. Save the expense to keep this change.');
    } else {
      setNotice('');
    }
  };

  const handleLoadSavedPreview = async (photo) => {
    if (!expenseId || photo.savedIndex === null || photo.loadingPreview || loadingPreviewIdsRef.current.has(photo.id)) {
      return;
    }
    loadingPreviewIdsRef.current.add(photo.id);
    const updateEntry = (patch) => {
      if (!mountedRef.current) return;
      const next = photosRef.current.map(p => (p.id === photo.id ? { ...p, ...patch } : p));
      photosRef.current = next;
      setPhotos(next);
    };

    updateEntry({ loadingPreview: true, previewError: false });
    try {
      const endpoint = receiptPhotoEndpoint(expenseId, photo.savedIndex, photo.initialCount);
      const res = await api.get(endpoint, { responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const stillPresent = mountedRef.current && photosRef.current.some(p => p.id === photo.id);
      if (!stillPresent) {
        URL.revokeObjectURL(url);
        return;
      }
      registerUrl(url);
      updateEntry({ previewUrl: url, loadingPreview: false, previewError: false });
    } catch {
      updateEntry({ loadingPreview: false, previewError: true });
    } finally {
      loadingPreviewIdsRef.current.delete(photo.id);
    }
  };

  const handleThumbImageError = (photoId) => {
    const target = photosRef.current.find(p => p.id === photoId);
    if (target?.previewUrl) revokeUrl(target.previewUrl);
    const next = photosRef.current.map(p =>
      (p.id === photoId ? { ...p, previewUrl: null, previewError: true } : p)
    );
    photosRef.current = next;
    setPhotos(next);
  };

  const runScan = async (mode) => {
    const current = photosRef.current;
    const targets = mode === 'append' ? current.filter(p => !p.receipt) : current;
    if (targets.length === 0 || scanning || scanningRef.current) return;

    scanningRef.current = true;
    onScanningChangeRef.current?.(true);
    setError('');
    setNotice('');
    const newTargets = targets.filter(p => !p.receipt);
    setStatusMessage(
      newTargets.length > 1
        ? `Preparing ${newTargets.length} photos…`
        : 'Reading your receipt…'
    );

    try {
      const compressedById = new Map();
      for (let i = 0; i < newTargets.length; i += 1) {
        const target = newTargets[i];
        try {
          const dataUrl = await compressReceiptImage(target.file, targets.length);
          compressedById.set(target.id, dataUrl);
        } catch (compErr) {
          const photoIndex = current.findIndex(p => p.id === target.id) + 1;
          const label = target.file?.name ? `Photo ${photoIndex} (${target.file.name})` : `Photo ${photoIndex}`;
          throw new Error(`${label}: ${compErr.message || 'Could not read this image.'}`);
        }
      }

      if (!mountedRef.current) return;
      setStatusMessage(
        targets.length === 1
          ? 'Reading your receipt…'
          : `Reading ${targets.length} receipts…`
      );

      const hasExisting = targets.some(p => Boolean(p.receipt?.key));
      let payload;
      if (!hasExisting && targets.length === 1) {
        payload = { groupId, image: compressedById.get(targets[0].id), itemLanguage };
      } else if (!hasExisting) {
        payload = { groupId, images: targets.map(t => compressedById.get(t.id)), itemLanguage };
      } else {
        payload = {
          groupId,
          entries: targets.map(t =>
            (t.receipt?.key ? { key: t.receipt.key } : { image: compressedById.get(t.id) })
          ),
          itemLanguage,
        };
      }

      const { data } = await api.post('/api/receipts/scan', payload);
      if (!mountedRef.current) return;

      const returnedReceipts = Array.isArray(data.receipts)
        ? data.receipts
        : (data.receipt ? [data.receipt] : []);
      const receiptByTargetId = new Map();
      targets.forEach((target, idx) => {
        if (returnedReceipts[idx]) {
          receiptByTargetId.set(target.id, returnedReceipts[idx]);
        }
      });

      const nextPhotos = photosRef.current.map(p => {
        const updatedReceipt = receiptByTargetId.get(p.id);
        return updatedReceipt ? { ...p, receipt: updatedReceipt } : p;
      });
      commitPhotos(nextPhotos, { notifyReceipts: true });
      onScanResultRef.current?.(data, { mode, scannedCount: targets.length });
    } catch (err) {
      if (!mountedRef.current) return;
      const code = err.response?.data?.code;
      const serverMsg = err.response?.data?.error;
      if (mode === 'append' && code === 'NO_ITEMS') {
        setError(
          `${serverMsg || 'No items found on the new photo.'} If this photo is a receipt cover/summary or continuation page, tap Re-read all instead.`
        );
      } else {
        setError(serverMsg || err.message || 'Could not read the receipt photo(s)');
      }
    } finally {
      scanningRef.current = false;
      if (mountedRef.current) {
        setStatusMessage('');
        onScanningChangeRef.current?.(false);
      }
    }
  };

  const pendingCount = photos.filter(p => !p.receipt).length;
  const savedCount = photos.length - pendingCount;
  const atLimit = photos.length >= MAX_RECEIPT_IMAGES;

  let heading;
  let subtext;
  if (scanning) {
    heading = statusMessage || 'Reading your receipt…';
    subtext = 'This usually takes 5–15 seconds';
  } else if (photos.length === 0) {
    heading = 'Have a receipt?';
    subtext = 'Take a photo or upload one or more photos (including multi-page receipts) to fill in items';
  } else if (pendingCount > 0 && savedCount === 0) {
    heading = pendingCount === 1 ? '1 receipt photo ready' : `${pendingCount} receipt photos ready`;
    subtext = 'Add more for long or multiple receipts, then tap Read';
  } else if (pendingCount > 0 && savedCount > 0) {
    heading = `${savedCount} saved · ${pendingCount} new`;
    subtext = 'Add new photos to existing items, or re-read all together';
  } else {
    heading = savedCount === 1 ? '1 receipt attached' : `${savedCount} receipts attached`;
    subtext = hasItems
      ? 'Check the items below, or add more photos'
      : 'Photos will stay attached to this expense. Add more or read them into items.';
  }

  return (
    <div className="receipt-scan">
      <div className="receipt-scan-header">
        <div className="receipt-scan-text" aria-live="polite">
          {heading}
          <small>{subtext}</small>
        </div>
        <label className="receipt-language">
          Item names
          <select
            value={itemLanguage}
            onChange={(e) => changeItemLanguage(e.target.value)}
            disabled={scanning}
          >
            <option value="original">As printed</option>
            <option value="zh-TW">繁體中文</option>
            <option value="en">English</option>
          </select>
        </label>
      </div>

      {/* Camera input: opens rear camera directly on mobile */}
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handleFilesSelected}
        disabled={scanning || atLimit}
        data-testid="receipt-camera-input"
        aria-hidden="true"
        tabIndex={-1}
        hidden
      />
      {/* Library/file input: no capture attribute so mobile can pick from gallery, supports multi-select */}
      <input
        ref={uploadInputRef}
        type="file"
        accept="image/*"
        multiple
        onChange={handleFilesSelected}
        disabled={scanning || atLimit}
        data-testid="receipt-upload-input"
        aria-hidden="true"
        tabIndex={-1}
        hidden
      />

      <div className="receipt-picker-buttons">
        <button
          type="button"
          className={photos.length === 0 ? 'receipt-btn-primary' : 'receipt-btn-secondary'}
          disabled={scanning || atLimit}
          onClick={() => cameraInputRef.current?.click()}
        >
          <i className="fi fi-rr-camera" aria-hidden="true"></i> {photos.length > 0 ? 'Take another' : 'Take photo'}
        </button>
        <button
          type="button"
          className="receipt-btn-secondary"
          disabled={scanning || atLimit}
          onClick={() => uploadInputRef.current?.click()}
        >
          <i className="fi fi-rr-picture" aria-hidden="true"></i> {photos.length > 0 ? 'Add photos' : 'Upload photos'}
        </button>
        {photos.length > 0 && (
          <span className="receipt-count-hint">
            {photos.length}/{MAX_RECEIPT_IMAGES}
          </span>
        )}
      </div>

      {photos.length > 0 && (
        <div className="receipt-thumbs" role="list" aria-label="Selected receipt photos">
          {photos.map((photo, index) => (
            <div key={photo.id} className="receipt-thumb" role="listitem">
              <span className="receipt-thumb-index" aria-hidden="true">{index + 1}</span>
              {photo.previewUrl ? (
                <button
                  type="button"
                  className="receipt-thumb-preview-btn"
                  onClick={() => setLightbox({
                    src: photo.previewUrl,
                    caption: `Receipt ${index + 1} of ${photos.length}`,
                  })}
                  aria-label={`Preview receipt photo ${index + 1}`}
                >
                  <img
                    src={photo.previewUrl}
                    alt={`Receipt ${index + 1}`}
                    decoding="async"
                    onError={() => handleThumbImageError(photo.id)}
                  />
                </button>
              ) : photo.receipt ? (
                <button
                  type="button"
                  className={`receipt-thumb-placeholder ${photo.loadingPreview ? 'is-loading' : ''}`}
                  disabled={photo.loadingPreview || !expenseId || photo.savedIndex === null}
                  onClick={() => handleLoadSavedPreview(photo)}
                  aria-label={`Load preview for receipt photo ${index + 1}`}
                >
                  <i className="fi fi-rr-receipt" aria-hidden="true"></i>
                  <span>
                    {photo.loadingPreview ? 'Loading…' : photo.previewError ? 'Retry' : 'Preview'}
                  </span>
                </button>
              ) : (
                <div className="receipt-thumb-placeholder receipt-thumb-error" aria-label={`Receipt photo ${index + 1} preview unavailable`}>
                  <i className="fi fi-rr-exclamation-triangle" aria-hidden="true"></i>
                  <span>No preview</span>
                </div>
              )}
              {!photo.receipt && (
                <span className="receipt-thumb-badge">New</span>
              )}
              <button
                type="button"
                className="receipt-thumb-remove"
                disabled={scanning}
                onClick={() => handleRemovePhoto(photo.id)}
                aria-label={`Remove receipt photo ${index + 1}`}
              >
                <i className="fi fi-rr-cross-small" aria-hidden="true"></i>
              </button>
            </div>
          ))}
        </div>
      )}

      {photos.length > 0 && (
        <div className="receipt-read-actions">
          {pendingCount > 0 && !hasItems && (
            <button
              type="button"
              className="receipt-btn-primary"
              disabled={scanning}
              onClick={() => runScan('replace')}
            >
              <i className="fi fi-rr-receipt" aria-hidden="true"></i>{' '}
              {photos.length === 1 ? 'Read receipt' : `Read ${photos.length} receipts`}
            </button>
          )}
          {pendingCount > 0 && hasItems && (
            <>
              <button
                type="button"
                className="receipt-btn-primary"
                disabled={scanning}
                onClick={() => runScan('append')}
              >
                <i className="fi fi-rr-plus-small" aria-hidden="true"></i>{' '}
                {pendingCount === 1 ? 'Add to items' : `Add ${pendingCount} to items`}
              </button>
              <button
                type="button"
                className="receipt-btn-secondary"
                disabled={scanning}
                onClick={() => runScan('replace')}
              >
                <i className="fi fi-rr-refresh" aria-hidden="true"></i> Re-read all ({photos.length})
              </button>
            </>
          )}
          {pendingCount === 0 && savedCount > 0 && (
            <button
              type="button"
              className={hasItems ? 'receipt-btn-secondary' : 'receipt-btn-primary'}
              disabled={scanning}
              onClick={() => runScan('replace')}
            >
              <i className="fi fi-rr-refresh" aria-hidden="true"></i>{' '}
              {hasItems
                ? (savedCount === 1 ? 'Re-read receipt' : `Re-read all (${savedCount})`)
                : (savedCount === 1 ? 'Read receipt' : `Read ${savedCount} receipts`)}
            </button>
          )}
        </div>
      )}

      {notice && (
        <div className="receipt-scan-notice" role="status">
          {notice}
        </div>
      )}
      {error && (
        <div className="receipt-scan-error" role="alert">
          {error}
        </div>
      )}

      <ReceiptLightbox
        src={lightbox?.src}
        alt={lightbox?.caption}
        caption={lightbox?.caption}
        onClose={closeLightbox}
      />
    </div>
  );
};

export default ReceiptScanner;
