// The one definition of "words on a screen", used for the limit of the create dialog (<= 60 in its default state):
// visible text only. A <select> counts only its chosen option. Not counted: hidden elements ([hidden], display:none,
// visibility:hidden), screen-reader text (.sr-only), <datalist>, a closed <details> except its summary, tooltips, and
// what is typed in boxes. Placeholders of visible empty boxes are counted apart. A word starts with a letter or digit.
/** A page expression: { words, placeholders } of the element matching `selector`. */
export const countWords = (selector) => `(() => { const root = document.querySelector(${JSON.stringify(selector)}); let text = ''; let ph = '';
  const walk = (n) => {
    if (n.nodeType === 3) { text += ' ' + n.nodeValue; return; }
    if (n.nodeType !== 1) return;
    const cs = getComputedStyle(n);
    if (n.hidden || n.classList.contains('sr-only') || cs.display === 'none' || cs.visibility === 'hidden' || n.tagName === 'DATALIST') return;
    if (n.tagName === 'SELECT') { text += ' ' + (n.selectedOptions[0]?.textContent || ''); return; }
    if (n.tagName === 'INPUT' || n.tagName === 'TEXTAREA') { if (!n.value && n.placeholder) ph += ' ' + n.placeholder; return; }
    const kids = n.tagName === 'DETAILS' && !n.open ? n.querySelectorAll(':scope > summary') : n.childNodes;
    for (const k of kids) walk(k);
  };
  walk(root);
  const count = (t) => (t.match(/[\\p{L}\\p{N}][\\p{L}\\p{N}.,:/×+-]*/gu) || []).length;
  return { words: count(text), placeholders: count(ph) }; })()`;
