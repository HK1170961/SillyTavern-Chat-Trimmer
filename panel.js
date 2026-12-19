import { createBrowserClient } from './browser.js';

const template = `
<details id="panel">
<summary><span>✂　聊天精简</span><span class="version">1.1.0</span></summary>
<main>
  <div class="row"><button id="current">当前聊天</button><button id="reload" class="quiet">刷新列表</button></div>
  <label>角色<select id="who"></select></label>
  <label>聊天文件<select id="file"></select></label>
  <div id="stats" role="status">展开后加载角色列表</div>
  <section>
    <button id="hiddenCut" disabled>一键切割隐藏楼层</button>
    <p id="hiddenInfo"></p>
    <label class="check" id="specialLine" hidden><input type="checkbox" id="includeSpecial">同时移除带隐藏标记的特殊消息</label>
    <div class="switch"><button id="recent" aria-pressed="true">最近 N 层</button><button id="ranges" aria-pressed="false">指定楼层</button></div>
    <div id="lastForm">
      <label>保留最后几层<input id="count" type="number" min="1" step="1" value="50"></label>
      <label class="check"><input type="checkbox" id="first">另保留第 0 层（开场白）</label>
    </div>
    <div id="rangeForm" hidden>
      <label>要保留的楼层<textarea id="range" rows="2" maxlength="4000" placeholder="例如 0, 15-20, 100-120"></textarea></label>
      <p>从 #0 开始，区间包含两端。多个区间用逗号分隔。</p>
    </div>
    <button class="primary" id="preview" disabled>预览精简结果</button>
    <p id="empty">预览不会修改聊天。写入后楼层会重新编号，原角色卡不变。</p>
  </section>
  <section id="result" hidden>
    <strong>结果预览</strong>
    <div id="numbers"></div><div id="bar"><div></div></div>
    <p id="spans"></p><div id="samples"></div>
    <button class="primary" id="apply">备份并精简原聊天</button>
  </section>
  <div id="notice" role="status" aria-live="polite"></div>
  <section>
    <div class="row"><strong>恢复备份</strong><span id="backupCount"></span></div>
    <p>备份仅保存在当前浏览器。清除网站数据或退出无痕窗口前，请下载重要备份。</p>
    <div id="history"></div>
  </section>
</main>
<dialog id="confirm" aria-labelledby="question">
  <strong id="question"></strong><p id="details"></p><p id="confirmHelp"></p>
  <div class="row" id="actions"><button id="cancel" autofocus>取消</button><button class="primary" id="yes">确认写入</button></div>
</dialog>
</details>`;

export function currentTarget(ctx) {
    if (ctx.groupId != null && ctx.groupId !== '') return null;
    const who=ctx.characters?.[ctx.characterId]?.avatar;
    return who && ctx.chatId ? {who,file:ctx.chatId+'.jsonl'} : null;
}

export function mountPanel(tavern, getContext) {
    const container=document.getElementById('extensions_settings');
    if (!container || document.getElementById('chat-trimmer-extension')) return;
    const host=document.createElement('div');
    host.id='chat-trimmer-extension';
    host.className='extension_container';
    const root=host.attachShadow({mode:'open'});
    root.innerHTML=template;
    const style=document.createElement('link');
    style.rel='stylesheet';
    style.href=new URL('./panel.css',import.meta.url).href;
    root.prepend(style);
    container.prepend(host);
    const $=id=>root.getElementById(id);
    // Keep typed ranges and Enter out of SillyTavern's global shortcuts.
    for (const type of ['keydown','keyup','keypress']) root.addEventListener(type,event=>event.stopPropagation());
    const active=({who,file})=>{
        const now=currentTarget(getContext());
        return now?.who===who && now.file===file;
    };
    const browser=createBrowserClient(fetch,undefined,{
        characters:()=>getContext().characters,
        beforeSave(target,rows) {
            if (!active(target)) return;
            const ctx=getContext();
            if (tavern.isGenerating?.() || tavern.isChatSaving || document.querySelector('#chat .edit_textarea, #chat .reasoning_edit_textarea')) {
                throw Error('当前聊天正在生成、编辑或保存，请结束后再试。');
            }
            if (!ctx.reloadCurrentChat || ctx.chat?.length!==rows.length-1 || ctx.chat.some((m,i)=>{
                const saved=rows[i+1];
                return m.mes!==saved.mes || !!m.is_system!==!!saved.is_system || !!m.is_user!==!!saved.is_user || m.swipe_id!==saved.swipe_id;
            })) throw Error('当前聊天与已保存的文件不同。请保存聊天并刷新列表后再试。');
        },
    });

    const fmt = bytes => bytes < 1024 ? bytes+' B' : bytes < 1048576 ? (bytes/1024).toFixed(1)+' KiB' : (bytes/1048576).toFixed(2)+' MiB';
    const elem = (tag, text='', cls='') => {
        const el=document.createElement(tag);
        el.textContent=text;
        el.className=cls;
        return el;
    };
    let data, preview, pending, mode='recent', loading=false;
    const target = () => ({who:$('who').value,file:$('file').value});
    function notice(message='',error=false) {
        $('notice').textContent=message;
        $('notice').className=error?'error':'';
        if (message) $('notice').scrollIntoView({block:'nearest'});
    }
    const request=(op,fields={})=>browser(op,{...target(),version:data?.version,...fields});
    function invalidate() {
        preview=null;
        $('result').hidden=true;
        $('empty').hidden=false;
        $('samples').replaceChildren();
    }
    async function run(task) {
        if (loading) return;
        loading=true;
        $('panel').setAttribute('aria-busy','true');
        root.querySelectorAll('main button,main input,select,textarea').forEach(el=>el.disabled=true);
        notice();
        try { await task(); }
        catch (e) { invalidate(); notice(e.message,true); }
        finally {
            loading=false;
            $('panel').setAttribute('aria-busy','false');
            root.querySelectorAll('main button,main input,select,textarea').forEach(el=>el.disabled=false);
            $('preview').disabled=!data || data.total<2;
            updateHiddenButton();
        }
    }
    function options(id,list,wanted) {
        $(id).replaceChildren(...list.map(s=>new Option(s,s)));
        if (list.length) $(id).prepend(new Option(id==='who'?'请选择角色':'请选择聊天文件','',true,true));
        $(id).value=list.includes(wanted)?wanted:'';
    }
    function reset() {
        invalidate();
        data=null;
        $('stats').textContent='正在读取所选数据，大文件可能需要一些时间…';
        $('history').replaceChildren();
        $('backupCount').textContent='';
        $('range').value='';
        $('count').max='';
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
        if (!$('file').value) { $('stats').textContent=$('file').options.length?'选择文件后才会读取聊天。':'该角色没有单人聊天文件。'; return; }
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
            const download=elem('button','下载 JSONL');
            download.onclick=()=>run(()=>request('download',{id:entry.id}));
            row.append(download);
            $('history').append(row);
        }
    }
    async function files(wanted) {
        reset();
        $('file').replaceChildren();
        if (!$('who').value) { $('stats').textContent=$('who').options.length?'请选择角色和聊天文件。':'没有找到角色聊天目录。'; return; }
        options('file',(await request('files')).items,wanted);
        await inspect();
    }
    async function reload(old=target()) {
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
        $('actions').hidden=false;
        $('confirmHelp').textContent='操作前会备份到本浏览器。请先关闭其他正在编辑此聊天的页面。';
        $('confirm').showModal();
    }
    $('cancel').onclick=()=>$('confirm').close();
    $('confirm').oncancel=e=>{ if (loading) e.preventDefault(); };
    $('yes').onclick=()=>{
        if (loading || !pending) return;
        const {op,fields}=pending;
        pending=null;
        $('actions').hidden=true;
        $('confirmHelp').textContent='正在备份并核对文件，请稍候…';
        run(async()=>{
            try {
                invalidate();
                const result=await request(op,fields);
                let done=(op==='apply'?'精简完成':'已恢复')+'，当前 '+result.total+' 层，'+fmt(result.size)+'。已备份原文件。';
                if (active(fields)) {
                    try {
                        await getContext().reloadCurrentChat();
                        if (active(fields) && getContext().chat.length!==result.total) throw Error();
                        done+=' 当前聊天已重新加载。';
                    } catch {
                        done+=' 当前聊天刷新失败，请重新加载酒馆，避免旧内容覆盖文件。';
                    }
                }
                try { await inspect(); notice(done); }
                catch { notice(done+' 请刷新列表核对文件。',true); }
            } finally { $('confirm').close(); }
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

    $('current').onclick=()=>run(async()=>{
        const now=currentTarget(getContext());
        if (!now) throw Error('请先打开一个单人聊天，或直接从下面的列表选择文件。');
        await reload(now);
        if (target().who!==now.who || target().file!==now.file) throw Error('找不到当前聊天，请先保存它。');
    });
    let initialized=false;
    $('panel').ontoggle=()=>{
        if ($('panel').open && !initialized) {
            initialized=true;
            run(reload);
        }
    };
}
