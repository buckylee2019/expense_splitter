import { toDatetimeLocal } from './dateUtils';

const round2 = (n) => Math.round(n * 100) / 100;
const hasPositiveTaxAdjustment = (adjustments = []) =>
  adjustments.some(adj => adj?.type === 'tax' && Number(adj.amount) > 0);

// Combine a /api/receipts/scan response with the expense form state.
// - 'replace': initial read or re-reading all attached photos together.
// - 'append': adding newly scanned receipt(s) onto existing itemized lines.
export const applyReceiptScanResult = ({
  data,
  mode,
  currentItemized,
  currentForm,
  members = [],
  preserveDate = false,
}) => {
  const everyone = members.map(member => member.user);
  const newItems = (data.items || []).map(item => ({ ...item, assignees: [...everyone] }));
  const newAdjustments = data.adjustments || [];
  const newRefund = Number(data.taxRefund) > 0 ? Number(data.taxRefund) : 0;
  // Form amount is the bill before any tax refund (see netOfRefund)
  const newGross = round2((Number(data.total) || 0) + newRefund);

  if (mode === 'append' && currentItemized && currentForm.splitType === 'itemized') {
    const prevRefund = Number(currentItemized.taxRefund?.received) || 0;
    const totalRefund = round2(prevRefund + newRefund);
    const nextAmount = round2((parseFloat(currentForm.amount) || 0) + newGross);
    const warnings = [];

    if (data.currency && currentForm.currency && data.currency !== currentForm.currency) {
      warnings.push(
        `Added receipt is in ${data.currency}, while this expense is in ${currentForm.currency}. Check the total and item amounts.`
      );
    }

    // Prevent a non-refunded receipt's printed tax rate from absorbing an existing tax refund.
    const mergedNewItems = prevRefund > 0 && newRefund === 0
      ? newItems.map(({ refundRate, ...rest }) => rest)
      : newItems;
    if ((prevRefund > 0) !== (newRefund > 0)) {
      warnings.push(
        'Only part of these receipts includes a tax refund. Review each item\'s tax rate so the refund is applied only to refunded items.'
      );
    }
    const prevTaxExclusive = hasPositiveTaxAdjustment(currentItemized.adjustments);
    const newTaxExclusive = hasPositiveTaxAdjustment(newAdjustments);
    if (totalRefund > 0 && prevTaxExclusive !== newTaxExclusive) {
      warnings.push(
        'One receipt lists tax separately while another includes tax in item prices. Double-check the tax refund allocation.'
      );
    }

    return {
      itemized: {
        items: [...(currentItemized.items || []), ...mergedNewItems],
        adjustments: [...(currentItemized.adjustments || []), ...newAdjustments],
        taxRefund: totalRefund > 0 ? { received: totalRefund } : null,
      },
      formPatch: {
        description: currentForm.description || data.merchant || '',
        amount: String(nextAmount),
        splitType: 'itemized',
      },
      warning: warnings.join(' '),
    };
  }

  const parsedDate = data.date ? toDatetimeLocal(data.date) : '';
  return {
    itemized: {
      items: newItems,
      adjustments: newAdjustments,
      taxRefund: newRefund > 0 ? { received: newRefund } : null,
    },
    formPatch: {
      description: currentForm.description || data.merchant || '',
      amount: String(newGross),
      currency: data.currency || currentForm.currency,
      date: (preserveDate && currentForm.date) ? currentForm.date : (parsedDate || currentForm.date),
      splitType: 'itemized',
    },
    warning: '',
  };
};
