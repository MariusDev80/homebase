export const a = (el: HTMLElement) => el.insertAdjacentHTML('beforeend', 'x');
export const b = (s: { bypassSecurityTrustHtml(v: string): unknown }) =>
  s.bypassSecurityTrustHtml('x');
export const c = (doc: Document, s: string) => doc.write(s);
export const d = (s: string) => new DOMParser().parseFromString(s, 'text/html');
export const e = (r: Range, s: string) => r.createContextualFragment(s);
export const f = (el: { setHTMLUnsafe(v: string): void }, s: string) => el.setHTMLUnsafe(s);
export const g = (el: Record<string, unknown>, s: string) => {
  el['inner' + 'HTML'] = s;
};
export const h = () => document.write('x');
export const i = () => Document.parseHTMLUnsafe('x');
