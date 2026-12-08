type El<K extends keyof HTMLElementTagNameMap> = HTMLElementTagNameMap[K];

/** Builds elements with DOM calls: Trusted Types pages reject innerHTML. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<El<K>> & { class?: string } = {}, ...children: (Node | string)[]): El<K> {
  const el = document.createElement(tag);
  const { class: cls, ...rest } = props;
  if (cls) el.className = cls;
  Object.assign(el, rest);
  el.append(...children);
  return el;
}

export const kbd = (k: string) => h('kbd', { textContent: k });
