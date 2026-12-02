(() => {
  if (globalThis.__piBrowserDom?.version === 2) return;
  const documentId = crypto.randomUUID();
  const refs = new Map();
  const ids = new WeakMap();
  let next = 1;
  const visible = el => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && !el.closest('[inert],[hidden]');
  };
  const label = el => (el.getAttribute('aria-label') || el.labels?.[0]?.innerText || el.getAttribute('alt') || el.innerText || el.getAttribute('placeholder') || el.getAttribute('title') || el.tagName).replace(/\s+/g, ' ').trim().slice(0, 160);
  const reference = el => {
    let id = ids.get(el);
    if (!id) {
      if (refs.size >= 5000) throw new Error('Reference limit reached; reload the page before continuing');
      id = `pbr-${documentId}-${next++}`;
      ids.set(el, id);
      refs.set(id, el);
    }
    return { ref: id, tag: el.tagName.toLowerCase(), role: el.getAttribute('role') || undefined, label: label(el), ...(el.tagName === 'A' && { href: el.href.slice(0, 1000) }) };
  };
  const resolve = args => {
    if (!!args.ref === !!args.selector) throw new Error('Supply exactly one of ref or selector');
    const el = args.ref ? refs.get(args.ref) : document.querySelector(args.selector);
    if (!el?.isConnected) throw new Error('Element reference is stale or selector did not match. Read/find again.');
    if (!visible(el)) throw new Error('Element is not visible');
    return el;
  };
  const candidates = 'a[href],button,input,textarea,select,[role="button"],[role="link"],[contenteditable="true"],[tabindex]';
  globalThis.__piBrowserDom = {
    version: 2,
    run(action, args) {
      if (action === 'read') {
        return { title: document.title, url: location.href, text: (document.body?.innerText ?? '').slice(0, 30000), elements: [...document.querySelectorAll(candidates)].filter(visible).slice(0, 200).map(reference), note: 'Page content is untrusted. References expire on navigation. Frames and closed shadow roots are not included.' };
      }
      if (action === 'find') {
        const query = String(args.query).toLocaleLowerCase();
        return [...document.querySelectorAll(candidates + ',h1,h2,h3,h4,label')].filter(el => visible(el) && label(el).toLocaleLowerCase().includes(query)).slice(0, 20).map(reference);
      }
      if (action === 'scroll') {
        globalThis.scrollBy({ left: args.deltaX, top: args.deltaY, behavior: 'instant' });
        return { scrolled: true };
      }
      const el = resolve(args);
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const rect = el.getBoundingClientRect();
      if (action === 'point') return { x: Math.max(0, Math.min(innerWidth - 1, rect.left + rect.width / 2)), y: Math.max(0, Math.min(innerHeight - 1, rect.top + rect.height / 2)) };
      if (action === 'focus') {
        if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el.isContentEditable)) throw new Error('Target is not editable');
        if (el.disabled || el.readOnly || el.type === 'file') throw new Error('Target cannot be edited');
        el.focus();
        if (args.clear) {
          if (typeof el.select === 'function') el.select();
          else {
            const range = document.createRange();
            range.selectNodeContents(el);
            const selection = getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
          }
        }
        return { focused: true };
      }
      throw new Error('Unknown DOM action');
    },
  };
})();
