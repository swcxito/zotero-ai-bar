export function showRipple(e: MouseEvent, btn: HTMLButtonElement) {
  const ripple = btn.ownerDocument!.createElement('span');
  ripple.className = 'ripple';

  const rect = btn.getBoundingClientRect();
  const size = Math.max(rect.width, rect.height);
  const hasPointerPosition = typeof e.clientX === 'number' && typeof e.clientY === 'number' && (e.clientX !== 0 || e.clientY !== 0);
  const clickX = hasPointerPosition ? e.clientX - rect.left : rect.width / 2;
  const clickY = hasPointerPosition ? e.clientY - rect.top : rect.height / 2;
  const x = clickX - size / 2;
  const y = clickY - size / 2;

  ripple.style.width = `${size}px`;
  ripple.style.height = `${size}px`;
  ripple.style.left = `${x}px`;
  ripple.style.top = `${y}px`;

  btn.appendChild(ripple);
  ripple.addEventListener('animationend', () => {
    ripple.remove();
  });
}
