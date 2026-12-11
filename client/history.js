import {query} from './api.js';
import {el,h,p,panel} from './ui.js';
import {sessionFor} from './offline.js';

export async function history(host,id,events) {
  const rows=await query('group/'+id+'/history',{signal:events.signal});
  if (events.signal.aborted) return;
  const session=sessionFor(id);
  const items=rows.map(event=>el('li',{},h(3,event.label),p(event.at,{class:'note'})));
  host.replaceChildren(h(2,'办理流水',{'data-history':id}),
    ...(session?[panel(p('离线暂存中：以下为开启时缓存的流水，核销结果返网同步后更新。',
      {class:'note','data-offline-banner':true}))]:[]),
    panel(rows.length?el('ol',{class:'rows'},...items):p('这个小组尚无办理记录。')));
}
