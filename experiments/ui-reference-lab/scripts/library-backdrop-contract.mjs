import assert from 'node:assert/strict';

export async function assertLibraryBackdrop(dialog) {
  const style = await dialog.evaluate(element => {
    const backdrop = getComputedStyle(element, '::backdrop');
    const probe = document.createElement('div');
    probe.style.background = 'color-mix(in srgb, var(--surface-canvas) 80%, transparent)';
    element.append(probe);
    const expected = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return { actual: backdrop.backgroundColor, expected, blur: backdrop.backdropFilter, duration: backdrop.animationDuration };
  });
  assert.equal(style.actual, style.expected, 'library backdrop must use the theme canvas at 80%');
  assert.equal(style.blur, 'blur(4px)');
  assert.equal(style.duration, '0.15s');
}
