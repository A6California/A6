/**
 * Read an HTML string to look at its text or structure, without running it.
 *
 * `div.innerHTML = html` on an element of the live page loads the string's
 * images and runs their `onerror`/`onload`, even when the element is never
 * shown. A document made by DOMParser loads nothing and runs nothing.
 *
 * @param {string} html
 * @returns {HTMLElement} the parsed body
 */
export function inertHtmlBody(html) {
  return new DOMParser().parseFromString(String(html ?? ''), 'text/html').body
}
