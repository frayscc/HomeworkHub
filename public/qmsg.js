function createQmsgGuide({cq,groupBinding,apply}) {
  const el=name=>document.getElementById('qm-'+name);
  const select=el('provider'), note=el('notice'), feedback=el('feedback');
  let schedule, changing=false, busy=false, timer;
  const showing=()=>select.value==='qmsg';
  async function api(action,body) {
    const res=await fetch('/api/qmsg/'+action+(action==='admin'?'':'?'+cq()),body?{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)
    }:{});
    const data=await res.json();
    if (!res.ok) throw Error(data.error || '操作未完成，请刷新。');
    return data;
  }
  async function run(output,fn) {
    if (busy) return;
    busy=true;
    output.textContent='正在处理…';
    try { output.textContent=await fn() || ''; }
    catch(e) { output.textContent=e.message || '网络异常，请刷新核对。'; }
    finally { busy=false; }
  }
  function render(data) {
    const q=data.qmsg, r=q.request;
    if (!schedule || q.group || r || schedule.qmsg.group || schedule.qmsg.request) select.value=q.group||r?'qmsg':'qq_official';
    schedule=data;
    select.disabled=!!(q.group || r);
    document.getElementById('qq-binding').hidden=showing();
    document.getElementById('qq-bound').hidden=showing();
    el('guide').hidden=el('status').hidden=!showing();
    clearTimeout(timer);
    if (!showing()) return groupBinding.render(data);
    el('status').textContent=q.status;
    el('target').textContent=q.group?'当前群 · '+q.group+(r?'（验证前仍使用此群）':''):!q.enabled?'请联系管理员启用公共机器人':
      '验证完成前，下方推送设置仍用于 QQ 官方机器人。';
    el('last').textContent=q.needsRebind?'学校账号已更换，请重新申请。':q.last?
      '最近推送 · '+new Date(q.last.createdAt).toLocaleString()+' · '+(q.last.ok?'发送成功':q.last.error):'';
    el('existing').hidden=!q.group;
    el('change').hidden=!!r || !q.enabled;
    el('change').textContent=changing?'取消更换':'更换群';
    el('test').disabled=!q.enabled || q.needsRebind;
    el('apply-box').hidden=!q.enabled || !!r || (!!q.group && !changing);
    el('invite').hidden=!q.link;
    if(q.link) el('invite').href=q.link;
    el('progress').hidden=!r;
    el('challenge').hidden=!r?.verifying;
    if(r) el('request').textContent='申请群 '+r.group+' · '+(r.notice || '等待管理员在平台完成绑定')+
      (r.verifying?' 请在 '+new Date(r.expires).toLocaleTimeString()+' 前填写。':'');
    if(r || q.last?.pending) timer=setTimeout(()=>{if(!el('guide').getClientRects().length) return;refresh();},5000);
  }
  async function refresh(full=false) {
    try {
      const res=await fetch('/api/qq/schedule?'+cq());
      if(!res.ok) throw Error();
      const data=await res.json();
      if(full || schedule?.provider!==data.schedule.provider) apply(data.schedule);
      else render(data.schedule);
    } catch { note.textContent='状态读取失败，请刷新。'; }
  }
  select.onchange=()=>{render(schedule);if(!showing()) groupBinding.open();};
  el('reload').onclick=()=>refresh();
  el('change').onclick=()=>{changing=!changing;render(schedule);};
  document.addEventListener('qq-delivery',()=>{if(showing()) refresh();});
  for(const action of ['apply','confirm','cancel','test','unlink']) el(action).onclick=()=>{
    const q=schedule.qmsg;
    const group=action==='apply'?el('group').value.trim():q.group;
    const prompt={apply:'确认申请绑定群 '+group+'？',test:'向群 '+group+' 发送测试消息？',
      cancel:'取消本次绑定申请？',unlink:'解除本班公共机器人绑定并关闭 QQ 推送？平台侧绑定需由管理员另行移除。',
      confirm:'切换至群 '+q.request?.group+' 并按已保存的 '+schedule.time+' 开启每日推送？'};
    if (!confirm(prompt[action])) return;
    run(note,async()=>{
      const result=await api(action,{group,requestId:q.request?.requestId,confirm:true,pin:el('pin').value});
      changing=false;
      el('pin').value=el('group').value='';
      await refresh(true);
      return result.pending?'已排队，请稍后查看回执。':action==='confirm'?'已启用，请核对推送时间。':'操作完成。';
    });
  };
  const button=(text,fn)=>{
    const b=document.createElement('button');
    b.className='btn sm';
    b.textContent=text;
    b.onclick=fn;
    return b;
  };
  async function admin(init=true) {
    try {
      const data=await api('admin');
      const requests=data.classes.filter(c=>c.request);
      el('count').textContent=requests.length+' 份申请 · 今日计数 '+data.used+' / 500';
      if(init) {
        el('enabled').checked=data.enabled;
        el('link').value=data.link;
        el('key').placeholder=data.configured?'已保存，留空保留':'仅首次配置时填写';
        el('settings').open=!data.configured;
      }
      const selected=new Set();
      const rows=el('rows');
      el('batch').hidden=requests.length<2;
      el('batch').onclick=()=>{
        if(!selected.size) {feedback.textContent='请勾选已在平台完成群绑定的申请。';return;}
        if(!confirm('确认这些群都已在平台完成绑定？将逐群发送口令。\n'+[...selected].map(c=>c.name+' · '+c.request.group).join('\n'))) return;
        run(feedback,async()=>{
          const failed=[];
          const count=selected.size;
          for(const c of selected) {
            try { await api('verify',{classId:c.id,requestId:c.request.requestId}); }
            catch(e) {failed.push(c.name+' '+e.message);}
          }
          await admin(false);
          return '已排队 '+(count-failed.length)+' 个群。'+failed.join('；');
        });
      };
      rows.replaceChildren();
      for (const c of [...requests,...data.classes.filter(c=>!c.request)]) {
        const row=document.createElement('div'), label=document.createElement('span'), r=c.request;
        label.textContent=[c.name,c.status,r?.group || c.group,r?.notice].filter(Boolean).join(' · ');
        row.className='qm-row';
        if(r && requests.length>1) {
          const check=document.createElement('input');
          check.type='checkbox';
          check.setAttribute('aria-label','选择 '+c.name);
          check.onchange=()=>check.checked?selected.add(c):selected.delete(c);
          row.append(check);
        }
        row.append(label);
        if(r) row.append(button('复制群号',async()=>{
          try {await navigator.clipboard.writeText(r.group);feedback.textContent='群号已复制。';}
          catch {feedback.textContent='请手动复制 '+r.group;}
        }),button(r.verifying?'重发口令':'发送口令',()=>{
          if(!confirm('确认已在 Qmsg酱控制台绑定 '+c.name+' 的群 '+r.group+'？将向该群发送一次性口令。')) return;
          run(feedback,async()=>{
            await api('verify',{classId:c.id,requestId:r.requestId});
            await admin(false);
            return '已排队。请等待群内口令，由班主任回填。';
          });
        }));
        rows.append(row);
      }
      el('log').replaceChildren(...data.records.map(r=>{
        const line=document.createElement('p');
        const name=data.classes.find(c=>c.id===r.classId)?.name || (r.classId?'历史班级':'学校');
        line.textContent=[new Date(r.createdAt).toLocaleString(),name,
          ({verify:'验证',homework:'作业',notice:'通知',test:'测试'})[r.kind],r.ok?'发送成功':r.error,r.ids?.join(', ')].filter(Boolean).join(' · ');
        return line;
      }));
      if(!data.records.length) el('log').textContent='暂无推送记录';
    } catch {feedback.textContent='暂时无法读取服务状态。';}
  }
  el('refresh').onclick=()=>admin(false);
  el('save').onclick=()=>run(feedback,async()=>{
    const key=el('key').value.trim();
    if(key && el('key').placeholder.includes('已保存') && !confirm('更换学校密钥后各班需重新验证，确认保存？')) return '';
    await api('settings',{key,enabled:el('enabled').checked,link:el('link').value.trim()});
    el('key').value='';
    await admin();
    return '设置已保存。';
  });
  el('admin-test').onclick=()=>run(feedback,async()=>{
    const group=el('test-group').value.trim();
    if(!confirm('使用已保存的设置向群 '+group+' 发送测试消息？')) return '';
    await api('admin-test',{group});
    await admin(false);
    return '已排队，请刷新查看回执。';
  });
  return {render,admin,showing,refresh};
}
