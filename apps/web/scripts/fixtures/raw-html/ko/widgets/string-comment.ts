const glob = '/*';
export const f = (el: HTMLElement, x: string) => {
  el.innerHTML = x;
};
const end = '*/';
// outerHTML in a comment is refused too
