// Produce a self-contained static document; resource reads use the same Run Files checks as the explorer.
import { parse } from 'parse5';
import { posix } from 'node:path';
import { attachmentImageType } from './media.mjs';

const allowed = new Set('main section article aside header footer nav div span p br hr h1 h2 h3 h4 h5 h6 strong em b i u s small mark sub sup code pre blockquote ol ul li dl dt dd table caption colgroup col thead tbody tfoot tr th td figure figcaption img details summary time address'.split(' '));
const attributes = new Set('class id style title lang dir colspan rowspan scope span width height alt open start'.split(' '));
const escape = text => text.replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[ch]);

/** Render passive HTML and resolve a bounded set of local stylesheets and raster images. */
export async function workingHtmlPreview(file, read) {
  const cache = new Map();
  let budget = 2 * 1024 * 1024;
  async function resource(url, image) {
    if (!url || /^(?:[a-z][a-z\d+.-]*:|\/|#)/i.test(url) || /[\\\x00-\x1f]/.test(url)) return '';
    let path;
    try { path = posix.join(posix.dirname(file.path), decodeURIComponent(url.split(/[?#]/)[0])); } catch { return ''; }
    if (path.startsWith('../') || !(image ? /\.(png|jpe?g|gif|webp)$/i : /\.css$/i).test(path)) return '';
    if (cache.has(path)) {
      const cached = cache.get(path);
      const bytes = Buffer.byteLength(cached);
      if (bytes > budget) return '';
      budget -= bytes;
      return cached;
    }
    if (cache.size >= 32 || budget <= 0) return '';
    let result = '';
    try {
      const data = await read(path, {raw:image});
      if (data.content != null && Buffer.byteLength(data.content) <= budget) {
        if (!image) result = data.content;
        else if (attachmentImageType(data.content) === data.mediaType) result = 'data:' + data.mediaType + ';base64,' + data.content.toString('base64');
      }
    } catch { /* Missing or inaccessible resources are omitted. */ }
    if (Buffer.byteLength(result) > budget) result = '';
    budget -= Buffer.byteLength(result);
    cache.set(path, result);
    return result;
  }
  async function render(node, depth) {
    if (depth > 100) return '';
    if (node.nodeName === '#text') return escape(node.value);
    const tag = node.tagName;
    if (tag && node.namespaceURI !== 'http://www.w3.org/1999/xhtml') return '';
    const attrs = Object.fromEntries((node.attrs || []).map(a => [a.name,a.value]));
    if (tag === 'style' || tag === 'link') {
      const css = tag === 'style' ? node.childNodes.map(n => n.value || '').join('') :
        attrs.rel?.toLowerCase() === 'stylesheet' ? await resource(attrs.href,false) : '';
      return css ? '<style>' + css.replace(/</g,'\\3c ') + '</style>' : '';
    }
    const wrapper = !tag || ['html','head','body','a'].includes(tag);
    if (!wrapper && !allowed.has(tag)) return '';
    let props = Object.entries(attrs).filter(([k]) => attributes.has(k)).map(([k,v]) => ' '+k+'="'+escape(v)+'"').join('');
    if (tag === 'img') {
      const src = await resource(attrs.src,true);
      return '<img'+props+(src ? ' src="'+src+'"' : '')+'>';
    }
    let children = '';
    for (const child of node.childNodes || []) children += await render(child,depth+1);
    if (wrapper) return children;
    return '<'+tag+props+'>'+children+(['br','hr','col'].includes(tag) ? '' : '</'+tag+'>');
  }
  const body = await render(parse(file.content),0);
  return '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; form-action \'none\'; base-uri \'none\'"><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{font-family:system-ui,sans-serif;overflow-wrap:anywhere}img{max-width:100%;height:auto}</style>'+body;
}
