import { VIEWED_JOBS_ENTRIES_KEY, VIEWED_JOBS_KEY } from './index'

/**
 * The "Recently viewed" script (S-007), as plain JavaScript for an inline `<script>`.
 *
 * It is inline, not a bundled `<script>` in the component, because a listing is rendered through
 * Astro's container, which has no bundle manifest: a bundled script there comes out as
 * `src="/…/RecentlyViewed.astro?astro&type=script…"`, a source path that 404s in production.
 * An inline script is the same wherever the page is rendered. It reads only this browser's
 * storage; the keys come from `./index`, and the tests run it against what `record` writes, so
 * the two cannot drift.
 *
 * What it does, once the browser is idle:
 * - shows the "Viewed" pill on cards whose job this browser has opened;
 * - fills the hidden `[data-recently-viewed]` list with the last jobs (title and path stored by
 *   the job page, or the `jobs` JSON the page carries) and reveals it, so a visitor with no
 *   history, no storage or no script never sees a placeholder.
 *
 * A stored link is drawn only if it is a path on this site: no control characters, spaces or
 * backslashes (browsers strip tabs and newlines, so `/<tab>//evil.example` would leave the site),
 * and the resolved URL must keep the page's origin. Titles go in with `textContent`.
 */
export const RECENTLY_VIEWED_SCRIPT = String.raw`(function(){
var section=document.querySelector('[data-recently-viewed]');
function run(){
var ids=[],known={};
try{
var raw=JSON.parse(localStorage.getItem('${VIEWED_JOBS_KEY}')||'[]');
if(Array.isArray(raw))ids=raw.filter(function(id,i){return typeof id==='string'&&id&&raw.indexOf(id)===i})
}catch(e){return}
try{
var saved=JSON.parse(localStorage.getItem('${VIEWED_JOBS_ENTRIES_KEY}')||'{}');
if(saved&&typeof saved==='object'&&!Array.isArray(saved))known=saved
}catch(e){}
if(!ids.length)return;
[].slice.call(document.querySelectorAll('[data-job-id]')).forEach(function(card){
if(ids.indexOf(card.getAttribute('data-job-id'))<0)return;
var label=card.querySelector('[data-viewed-label]');
if(!label)return;
label.classList.add('lp-job__viewed--shown');label.removeAttribute('aria-hidden')
});
var list=section&&section.querySelector('[data-recently-viewed-list]');
if(!list)return;
try{
var given=JSON.parse((section.querySelector('[data-recently-viewed-jobs]')||{}).textContent||'[]');
if(Array.isArray(given))given.forEach(function(job){if(job&&job.id!=null)known[String(job.id)]=job})
}catch(e){}
function onSite(url){
if(typeof url!=='string'||url.charAt(0)!=='/'||url.charAt(1)==='/'||/[\u0000-\u0020\u007f\\]/.test(url))return false;
try{return new URL(url,location.origin).origin===location.origin}catch(e){return false}
}
var limit=Number(section.getAttribute('data-limit'))||5,shown=0;
ids.forEach(function(id){
var job=known[id];
if(shown>=limit||!job||typeof job.title!=='string'||!job.title.trim()||!onSite(job.url))return;
var li=document.createElement('li'),a=document.createElement('a');
a.href=job.url;a.textContent=job.title;li.appendChild(a);list.appendChild(li);shown++
});
if(shown)section.hidden=false
}
(window.requestIdleCallback||function(f){setTimeout(f,1)})(run)
})();`
