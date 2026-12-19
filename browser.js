import { check, record, limit, hiddenFlag, selection } from './rules.js';

const bytes = text => new Blob([text]).size;
const encode = rows => rows.map(row => JSON.stringify(row)).join('\n');
const compare = new Intl.Collator('zh-CN', {numeric:true}).compare;

export function parseChat(raw) {
    check(typeof raw === 'string' && raw && bytes(raw) <= limit, '聊天为空或超过 128 MiB。');
    const rows = [];
    for (const [i,line] of raw.split('\n').entries()) {
        if (!line.trim()) continue;
        let item;
        try { item = JSON.parse(line.trim()); }
        catch { throw Error('第 '+(i+1)+' 行不是有效 JSON，已停止。'); }
        if (!rows.length) {
            check(record(item) && !('mes' in item) && (record(item.chat_metadata) ||
                'user_name' in item || 'character_name' in item), '缺少单人聊天文件头。');
            check(item.chat_metadata == null || record(item.chat_metadata), '聊天元数据异常。');
        } else {
            check(record(item) && typeof item.mes === 'string','第 '+(i+1)+' 行缺少消息正文。');
        }
        rows.push(item);
    }
    check(rows.length > 1, '没有有效楼层。');
    return rows;
}

export function planBrowser(rows, spec) {
    const [header, ...messages] = rows;
    const keep = selection(spec, messages.length, messages.map(hiddenFlag));
    const output = [structuredClone(header)];
    const meta = output[0].chat_metadata;
    // SillyTavern compares this header's integrity value with the existing file.
    if (meta) {
        delete meta.lastInContextMessageId;
        delete meta.timedWorldInfo;
    }
    const spans = [];
    for (let i=0; i<keep.length; i++) {
        if (!keep[i]) continue;
        output.push(messages[i]);
        if (!keep[i-1]) spans.push([i,i]);
        else spans.at(-1)[1] = i;
    }
    check(output.length > 1 && output.length < rows.length, '请至少保留一层并移除一层。');
    const sample = i => {
        const m = messages[i];
        return {i, who:m.is_system?'系统':m.is_user?'用户':'角色', text:m.mes.slice(0,160).replace(/\s+/g,' ').trim()};
    };
    return {output, summary:{spans, kept:output.length-1, size:bytes(encode(output)),
        first:sample(spans[0][0]), last:sample(spans.at(-1)[1])}};
}

// Index metadata separately so listing backups never reads old conversations into memory.
function localArchive() {
    let connection;
    function open() {
        return connection ??= new Promise((resolve,reject) => {
            const req = indexedDB.open('st-chat-trimmer',1);
            req.onupgradeneeded = () => {
                const db = req.result;
                db.createObjectStore('history',{keyPath:'id',autoIncrement:true}).createIndex('chat','key');
                db.createObjectStore('content');
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    }
    async function transaction(mode, fn) {
        const db = await open();
        return new Promise((resolve,reject) => {
            const tx = db.transaction(['history','content'],mode);
            const result = fn(tx.objectStore('history'),tx.objectStore('content'));
            tx.oncomplete = () => resolve(result());
            tx.onabort = () => reject(tx.error || Error('本地备份事务失败。'));
        });
    }
    return {
        async list(key) {
            const all = await transaction('readonly', history => {
                const req = history.index('chat').getAll(key);
                return () => req.result;
            });
            return all.reverse();
        },
        async get(key,id) {
            const raw = await transaction('readonly',(history,content) => {
                const info = history.get(id);
                const data = content.get(id);
                return () => info.result?.key === key && info.result.size === bytes(data.result) ? data.result : null;
            });
            check(typeof raw==='string','没有找到该聊天的完整备份。');
            return raw;
        },
        async put(key,raw) {
            const id = await transaction('readwrite',(history,content) => {
                const req = history.add({key,time:Date.now(),size:bytes(raw)});
                req.onsuccess = () => content.add(raw,req.result);
                return () => req.result;
            });
            check(await this.get(key,id) === raw,'本地备份校验失败。');
        },
    };
}

export function createBrowserClient(send = fetch, archive = localArchive(), host = {}) {
    let token, handle, avatars = new Set(), files = new Set(), folder;
    let snapshot, version = 0, verified;
    async function api(url, body) {
        const options = {cache:'no-store',redirect:'error'};
        if (body) {
            options.method = 'POST';
            options.headers = {'Content-Type':'application/json','X-CSRF-Token':token};
            options.body = JSON.stringify(body);
        }
        const response = await send(url, options);
        if (response.status === 401 || response.status === 403) throw Error('请重新登录酒馆并刷新本页。');
        if (response.status === 413) throw Error('服务器或反向代理拒绝了过大的请求，请检查上传大小限制。');
        const data = await response.json().catch(()=>null);
        check(data?.error !== 'integrity','聊天完整性检查未通过，请刷新后重新预览。');
        check(response.ok && data,'酒馆接口请求失败（'+response.status+'），请检查登录状态和版本。');
        return data;
    }
    async function account() {
        const user = await api('/api/users/me');
        check(typeof user.handle === 'string' && user.handle && (!handle || handle===user.handle),'酒馆账号已变化，请刷新页面。');
        handle = user.handle;
    }
    return async function request(op, args) {
        const {who,file,spec,id} = args;
        if (op==='characters') {
            snapshot = verified = folder = null;
            token = (await api('/csrf-token')).token;
            check(token,'无法取得酒馆请求令牌，请刷新页面。');
            await account();
            const loaded = host.characters?.();
            const list = loaded?.length ? loaded : await api('/api/characters/all',{});
            avatars = new Set(list.map(c=>c?.avatar).filter(s=>typeof s==='string' && s.endsWith('.png')));
            return {items:[...avatars].sort(compare)};
        }
        check(avatars.has(who),'请先选择角色。');
        const avatar_url = who;
        if (op==='files') {
            snapshot = verified = null;
            folder = who;
            files.clear();
            const list = await api('/api/characters/chats',{avatar_url,simple:true});
            check(Array.isArray(list) || list?.error===true,'无法取得聊天列表。');
            if (Array.isArray(list)) files = new Set(list.map(c=>c.file_name).filter(s=>typeof s==='string' && s.endsWith('.jsonl')));
            return {items:[...files].sort(compare).reverse()};
        }
        check(folder===who && files.has(file),'请重新选择聊天文件。');
        const key = JSON.stringify([handle,who,file]);
        const read = async () => {
            const result = await api('/api/chats/export',{avatar_url,file,exportfilename:file,is_group:false,format:'jsonl'});
            check(typeof result.result==='string','无法读取原始 JSONL，请检查酒馆版本。');
            return result.result;
        };
        if (op==='inspect') {
            snapshot = null;
            await account();
            const safe = await api('/api/files/sanitize-filename',{fileName:file});
            check(safe.fileName===file,'酒馆会改写该文件名，请先在酒馆中重命名聊天。');
            const raw = verified?.key===key ? verified.raw : await read();
            verified = null;
            const rows = parseChat(raw);
            const flags = rows.slice(1).map(hiddenFlag);
            let history;
            try { history = await archive.list(key); }
            catch { throw Error('无法打开浏览器备份库。请允许本站存储数据后重试。'); }
            snapshot = {key,raw,rows,version:++version};
            return {version,history,total:flags.length,size:bytes(raw),
                hidden:flags.filter(x=>x===1).length,special:flags.filter(x=>x===2).length};
        }
        check(snapshot?.key===key && snapshot.version===args.version,'请刷新列表并重新预览。');
        const {raw,rows} = snapshot;
        if (op==='preview') return planBrowser(rows,spec).summary;
        await account();
        if (op==='download') {
            const backup = await archive.get(key,id);
            const link = document.createElement('a');
            link.href = URL.createObjectURL(new Blob([backup],{type:'application/octet-stream'}));
            link.download = 'backup-'+id+'-'+file;
            link.click();
            setTimeout(()=>URL.revokeObjectURL(link.href),30000);
            return;
        }
        check(args.confirmed===true && ['apply','restore'].includes(op),'请确认操作。');
        host.beforeSave?.(args,rows);
        let chat;
        if (op==='restore') {
            chat = parseChat(await archive.get(key,id));
            const integrity = rows[0].chat_metadata?.integrity;
            if (integrity) (chat[0].chat_metadata ??= {}).integrity = integrity;
            check(encode(chat)!==encode(rows),'当前聊天已是这一版。');
        } else {
            chat = planBrowser(rows,spec).output;
        }
        const expected = encode(chat);
        check(bytes(expected)<=limit,'结果超过 128 MiB。');
        try { await archive.put(key,raw); }
        catch { throw Error('备份写入或校验失败，请检查浏览器存储空间。未提交修改。'); }
        // Never force a save. An old tab may still edit the file, so compare the full export too.
        check(await read()===raw,'预览后聊天发生变化，已停止。请刷新并重新预览。');
        await account();
        host.beforeSave?.(args,rows);
        snapshot = null;
        try {
            const saved = await api('/api/chats/save',{avatar_url,file_name:file.slice(0,-6),chat,force:false});
            check(saved.ok===true,'酒馆没有确认保存。');
            const actual = await read();
            check(actual===expected,'回读结果与预览不一致。');
            verified = {key,raw:actual};
            return {total:chat.length-1,size:bytes(actual)};
        } catch (error) {
            throw Error(error.message+' 已保留浏览器备份，请刷新列表核对文件后再操作。');
        }
    };
}
