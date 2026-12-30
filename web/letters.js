import { letterFor } from './tex.js';

/**
 * Turns the numbers of a khuur tab into note letters, as the notation library draws them. It adds the music piece by piece
 * while the page scrolls, so this keeps watching. Bar numbers are left alone: they hang from their line, notes sit on it.
 */
export function drawLetters(host, view) {
  const rename = root => {
    for (const text of root.querySelectorAll('text')) {
      const number = /^(\(?)(\d+)(\)?)$/.exec(text.textContent.trim());
      if (number && text.style.dominantBaseline === 'middle')
      {
        const before = text.getComputedTextLength();
        text.textContent = number[1] + letterFor(Number(number[2]), view().tuning.at(-1), view().key) + number[3];
        text.setAttribute('x', Number(text.getAttribute('x')) - (text.getComputedTextLength() - before) / 2); // keep it centred
      }
    }
  };
  const watcher = new MutationObserver(changes => {
    if (view()?.letters) for (const { addedNodes } of changes) for (const node of addedNodes) if (node.querySelectorAll) rename(node);
  });
  watcher.observe(host, { childList: true, subtree: true });
  return () => watcher.disconnect();
}
