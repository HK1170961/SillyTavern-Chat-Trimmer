'use strict';
const $ = id => document.getElementById(id);
const fmt = bytes => bytes < 1024 ? bytes+' B' : bytes < 1048576 ? (bytes/1024).toFixed(1)+' KiB' : (bytes/1048576).toFixed(2)+' MiB';
const elem = (tag, text='', cls='') => {
    const el=document.createElement(tag);
    el.textContent=text;
    el.className=cls;
    return el;
};
let token, data, preview, pending, mode='recent', loading=false;
const target = () => ({who:$('who').value,file:$('file').value});
function notice(message='',error=false) {
    $('notice').textContent=message;
    $('notice').className=error?'error':'';
    if (message) $('notice').scrollIntoView({block:'nearest'});
}
async function request(op,fields={}) {
    if (!token) {
        const t=await fetch('/csrf-token',{cache:'no-store'});
        token=(await t.json()).token;
    }
    const r=await fetch('/api/plugins/chat-trimmer/action',{
        method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':token},
        body:JSON.stringify({op,...target(),version:data?.version,...fields}),
    });
    if (r.status===403 || r.status===401) throw Error('请先登录酒馆，再刷新精简页面。');
    if (!r.headers.get('content-type')?.includes('application/json')) throw Error('服务未就绪，请确认已启用插件并重启酒馆。');
    const json=await r.json();
    if (!r.ok) throw Error(json.error || '读取失败，请刷新后重试。');
    return json;
}
function invalidate() {
    preview=null;
    $('result').hidden=true;
    $('empty').hidden=false;
    $('samples').replaceChildren();
}
async function run(task) {
    if (loading) return;
    loading=true;
    document.querySelectorAll('main button,main input,select,textarea').forEach(el=>el.disabled=true);
    notice();
    try { await task(); }
    catch (e) { invalidate(); notice(e.message,true); }
    finally {
        loading=false;
        document.querySelectorAll('main button,main input,select,textarea').forEach(el=>el.disabled=false);
        $('preview').disabled=!data || data.total<2;
        updateHiddenButton();
    }
}
function options(id,list,wanted) {
    $(id).replaceChildren(...list.map(s=>new Option(s,s)));
    if (list.includes(wanted)) $(id).value=wanted;
}
function reset() {
    invalidate();
    data=null;
    $('stats').textContent='正在核对聊天文件…';
    $('history').replaceChildren();
    $('backupCount').textContent='';
    $('range').value='';
    $('first').checked=false;
    $('includeSpecial').checked=false;
    $('specialLine').hidden=true;
    $('hiddenInfo').textContent='';
}
function updateHiddenButton() {
    const count=(data?.hidden||0)+($('includeSpecial').checked?(data?.special||0):0);
    $('hiddenCut').disabled=loading || !data || !count || count===data.total;
    $('hiddenCut').textContent='一键切割隐藏楼层'+(data?'（'+count+'）':'');
    $('specialLine').hidden=!data?.special;
    if (!data) return;
    $('hiddenInfo').textContent=(count===data.total?'全部楼层都将被移除，已阻止。':count?'将保留 '+(data.total-count)+' 层，先预览再确认。':'没有可移除的普通隐藏楼层。')+
        (data.special?' 另识别到 '+data.special+' 条带隐藏标记的特殊消息（如系统提示、注释或工具调用）。':'');
}
async function inspect() {
    reset();
    if (!$('file').value) { $('stats').textContent='该目录中没有单人聊天文件。'; return; }
    const result=await request('inspect').catch(e=>{ $('stats').textContent='读取未完成。'; throw e; });
    data=result;
    $('stats').textContent=data.total+' 层　·　#0 – #'+(data.total-1)+'　·　'+fmt(data.size)+'　·　隐藏标记 '+(data.hidden+data.special)+' 层';
    $('count').max=String(data.total);
    $('count').value=Math.min(50,Math.max(1,data.total-1));
    if (data.total<2) $('stats').textContent+='　仅一层，无法再精简';
    $('backupCount').textContent=data.history.length+' 份';
    for (const entry of data.history) {
        const row=elem('div','','backup');
        const when=new Date(entry.time).toLocaleString('zh-CN',{hour12:false});
        const btn=elem('button','恢复此版');
        btn.onclick=()=>ask('restore','恢复 '+when+' 的版本（'+fmt(entry.size)+'）？',{id:entry.id});
        row.append(elem('span',when+'　·　'+fmt(entry.size)),btn);
        $('history').append(row);
    }
}
async function files(wanted) {
    reset();
    $('file').replaceChildren();
    if (!$('who').value) { $('stats').textContent='没有找到角色聊天目录。'; return; }
    options('file',(await request('files')).items,wanted);
    await inspect();
}
async function reload() {
    const old=target();
    reset();
    $('who').replaceChildren();
    $('file').replaceChildren();
    options('who',(await request('characters')).items,old.who);
    await files(old.file);
}
function choose(m) {
    mode=m;
    invalidate();
    $('lastForm').hidden=m!=='recent';
    $('rangeForm').hidden=m!=='ranges';
    for (const k of ['recent','ranges']) $(k).setAttribute('aria-pressed',String(k===m));
}
async function showPreview(hiddenOnly=false) {
    invalidate();
    const spec=hiddenOnly ? {mode:'hidden',includeSpecial:$('includeSpecial').checked} :
        mode==='recent' ? {mode,count:$('count').valueAsNumber,first:$('first').checked} : {mode,text:$('range').value};
    const p=await request('preview',{spec});
    const spanText=p.spans.map(([a,b])=>a===b?'#'+a:'#'+a+'–#'+b).join('、');
    const fraction=p.size/data.size;
    $('numbers').textContent='保留 '+p.kept+' 层，移除 '+(data.total-p.kept)+' 层\n'+fmt(data.size)+' → '+fmt(p.size)+'（'+(fraction<=1?'减少 ':'增加 ')+Math.abs(100-fraction*100).toFixed(1)+'%）';
    $('bar').firstElementChild.style.width=Math.min(100,fraction*100)+'%';
    $('spans').textContent='原楼层 '+spanText;
    for (const s of p.kept===1?[p.first]:[p.first,p.last]) {
        const box=elem('div','','sample');
        box.append(elem('b','#'+s.i+' · '+s.who),elem('p',s.text||'（空正文）'));
        $('samples').append(box);
    }
    const action=hiddenOnly?(spec.includeSpecial?'移除全部隐藏楼层（包括特殊消息）':'移除隐藏楼层'):'按楼层精简';
    $('apply').textContent=hiddenOnly?'备份并移除隐藏楼层':'备份并精简原聊天';
    preview={spec,summary:action+'\n保留 '+p.kept+' 层，移除 '+(data.total-p.kept)+' 层。\n'+spanText};
    $('empty').hidden=true;
    $('result').hidden=false;
    $('result').scrollIntoView({block:'nearest'});
}
function ask(op,summary,params) {
    if (!data || loading) return;
    pending={op,fields:{...params,confirmed:true,version:data.version,...target()}};
    $('question').textContent=op==='apply'?'精简原聊天？':'恢复原聊天？';
    $('details').textContent=$('who').value+'\n'+$('file').value+'\n\n'+summary;
    $('confirm').showModal();
}
$('cancel').onclick=()=>$('confirm').close();
$('yes').onclick=()=>{
    $('confirm').close();
    const {op,fields}=pending;
    run(async()=>{
        invalidate();
        const result=await request(op,fields);
        const done=(op==='apply'?'精简完成':'已恢复')+'，当前 '+result.total+' 层，'+fmt(result.size)+'。操作前的版本已备份，请重新打开聊天。';
        try { await inspect(); notice(done); }
        catch { notice(done+' 列表刷新失败，请刷新本页。',true); }
    });
};
$('recent').onclick=()=>choose('recent');
$('ranges').onclick=()=>choose('ranges');
for (const key of ['count','range','first']) $(key).oninput=invalidate;
$('who').onchange=()=>run(()=>files());
$('file').onchange=()=>run(inspect);
$('reload').onclick=()=>run(reload);
$('preview').onclick=()=>run(showPreview);
$('hiddenCut').onclick=()=>run(()=>showPreview(true));
$('includeSpecial').onchange=()=>{ invalidate(); updateHiddenButton(); };
$('apply').onclick=()=>{ if (preview) ask('apply',preview.summary,{spec:preview.spec}); };
run(reload);
