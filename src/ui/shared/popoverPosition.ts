export function popoverPosition(
  selectionRect: Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom' | 'width'>,
  popoverSize: { width: number; height: number },
  viewportSize: { width: number; height: number },
  gap = 8,
  preferBelow = false
): { left: number; top: number; placement: 'above' | 'below' } {
  const maximumLeft = Math.max(gap, viewportSize.width - popoverSize.width - gap);
  const preferredLeft = selectionRect.left + selectionRect.width / 2 - popoverSize.width / 2;
  const left = Math.max(gap, Math.min(preferredLeft, maximumLeft));
  const aboveTop = selectionRect.top - popoverSize.height - gap;
  const placement =
    aboveTop >= gap && (!preferBelow || selectionRect.bottom + popoverSize.height + 2 * gap > viewportSize.height) ? 'above' : 'below';
  const preferredTop = placement === 'above' ? aboveTop : selectionRect.bottom + gap;
  const maximumTop = Math.max(gap, viewportSize.height - popoverSize.height - gap);
  return { left, top: Math.max(gap, Math.min(preferredTop, maximumTop)), placement };
}
