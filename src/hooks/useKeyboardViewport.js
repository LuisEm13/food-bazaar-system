import { useEffect } from 'react';

const typingInputTypes = new Set(['text', 'search', 'email', 'tel', 'url', 'password', 'number', 'date', 'datetime-local', 'month', 'time', 'week']);
const fieldGap = 12;
const keyboardHeightThreshold = 100;
const suggestionSpace = 112;

function acceptsTyping(element) {
  if (element?.closest('[inputmode="none"]') || element?.matches(':disabled, [readonly]')) return false;
  return element?.isContentEditable || element instanceof HTMLTextAreaElement
    || (element instanceof HTMLInputElement && typingInputTypes.has(element.type));
}

function scrollParents(field, dialog) {
  const parents = [];
  for (let parent = field.parentElement; parent && parent !== document.scrollingElement; parent = parent.parentElement) {
    if (/^(auto|scroll)$/.test(getComputedStyle(parent).overflowY) && parent.scrollHeight > parent.clientHeight) {
      parents.push(parent);
    }
    if (parent === dialog) break;
  }
  return parents;
}

function innerBounds(element, viewport) {
  const top = element.getBoundingClientRect().top + element.clientTop;
  return { top: Math.max(top, viewport.top), bottom: Math.min(top + element.clientHeight, viewport.bottom) };
}

function scrollDistance(field, { top, bottom }, reserve) {
  const bounds = field.getBoundingClientRect();
  const start = top + fieldGap;
  const minimumEnd = start + bounds.height;
  const end = Math.max(minimumEnd, bottom - fieldGap - reserve);
  if (bounds.top < start) return Math.floor(bounds.top - start);
  if (bounds.bottom > end) return Math.ceil(bounds.bottom - end);
  return 0;
}

function placeSuggestions(anchor, { top, bottom }) {
  // Search feedback can extend the wrapper while the public suggestions load.
  const inputBottom = anchor.querySelector('input').getBoundingClientRect().bottom;
  const below = bottom - inputBottom - fieldGap;
  const above = anchor.getBoundingClientRect().top - top - fieldGap;
  const placeAbove = below < suggestionSpace && above > below;
  anchor.toggleAttribute('data-keyboard-suggestions-above', placeAbove);
  anchor.style.setProperty('--keyboard-suggestions-height', `${Math.max(0, Math.floor(placeAbove ? above : below))}px`);
}

export default function useKeyboardViewport() {
  useEffect(() => {
    if (!navigator.maxTouchPoints && !window.matchMedia('(any-pointer: coarse)').matches) return;

    const root = document.documentElement;
    const visual = window.visualViewport;
    let frame = 0;
    let layoutWidth = window.innerWidth;
    let restingHeight = window.innerHeight;
    let lastVisibleHeight = 0;
    let lastField;
    let anchor;
    let keyboardOpen = false;

    function clearSuggestions() {
      anchor?.removeAttribute('data-keyboard-suggestions-above');
      anchor?.style.removeProperty('--keyboard-suggestions-height');
      anchor = null;
    }

    function clearViewport() {
      root.removeAttribute('data-keyboard-open');
      root.style.removeProperty('--keyboard-top');
      root.style.removeProperty('--keyboard-bottom-inset');
      root.style.removeProperty('--keyboard-visible-height');
      clearSuggestions();
    }

    function sync() {
      frame = 0;
      const layoutHeight = window.innerHeight;
      const height = visual?.height ?? layoutHeight;
      const top = Math.max(0, visual?.offsetTop ?? 0);
      const bottom = top + height;
      const active = document.activeElement;
      const field = acceptsTyping(active) ? active : null;
      // Some browsers also resize the layout viewport when opening the keyboard.
      if (layoutWidth !== window.innerWidth) {
        layoutWidth = window.innerWidth;
        restingHeight = layoutHeight;
      }
      const hasKeyboard = (field || keyboardOpen) && Math.abs((visual?.scale ?? 1) - 1) < 0.02
        && Math.max(layoutHeight, restingHeight) - height >= keyboardHeightThreshold;

      if (!hasKeyboard) {
        if (keyboardOpen) clearViewport();
        keyboardOpen = false;
        restingHeight = layoutHeight;
        return;
      }

      const reveal = !keyboardOpen || field !== lastField || Math.abs(height - lastVisibleHeight) >= 1;
      keyboardOpen = true;
      lastField = field;
      lastVisibleHeight = height;
      root.toggleAttribute('data-keyboard-open', true);
      root.style.setProperty('--keyboard-top', `${top}px`);
      root.style.setProperty('--keyboard-bottom-inset', `${Math.max(0, layoutHeight - bottom)}px`);
      root.style.setProperty('--keyboard-visible-height', `${height}px`);

      const nextAnchor = active?.closest('[data-keyboard-autocomplete]');
      if (anchor !== nextAnchor) {
        clearSuggestions();
        anchor = nextAnchor;
      }
      if (!field && !anchor) return;

      const target = field ?? active;
      const dialog = target.closest('dialog[open]');
      const header = !dialog && target.closest('.workspace')?.querySelector(':scope > .topbar');
      const parents = scrollParents(target, dialog);
      const viewport = { top: Math.max(top, header ? header.getBoundingClientRect().bottom : 0), bottom };

      if (reveal && field) {
        const reserve = anchor ? suggestionSpace : 0;
        for (const parent of parents) {
          parent.scrollTop += scrollDistance(field, innerBounds(parent, viewport), reserve);
        }
        if (!dialog) {
          const distance = scrollDistance(field, viewport, reserve);
          if (distance) window.scrollBy({ top: distance, behavior: 'instant' });
        }
      }

      if (anchor) placeSuggestions(anchor, parents.reduce((bounds, parent) => innerBounds(parent, bounds), viewport));
    }

    function schedule() {
      if (!frame) frame = window.requestAnimationFrame(sync);
    }

    function repositionSuggestions() {
      if (anchor) schedule();
    }

    document.addEventListener('focusin', schedule);
    document.addEventListener('focusout', schedule);
    // Scrolling updates popup space without pulling the user back to the focused field.
    document.addEventListener('scroll', repositionSuggestions, { capture: true, passive: true });
    window.addEventListener('resize', schedule);
    visual?.addEventListener('resize', schedule);
    visual?.addEventListener('scroll', schedule);
    schedule();

    return () => {
      document.removeEventListener('focusin', schedule);
      document.removeEventListener('focusout', schedule);
      document.removeEventListener('scroll', repositionSuggestions, true);
      window.removeEventListener('resize', schedule);
      visual?.removeEventListener('resize', schedule);
      visual?.removeEventListener('scroll', schedule);
      window.cancelAnimationFrame(frame);
      clearViewport();
    };
  }, []);
}
