import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { check, UserError, readChat, child, plan, vault, history, backupChat, commit } from './core.mjs';

export const info = {id:'chat-trimmer', name:'聊天精简', description:'按原楼层筛选单人聊天，原位写入并可从备份恢复。'};
const here = path.dirname(fileURLToPath(import.meta.url));
const busy = new Set();
const compare = new Intl.Collator('zh-CN',{numeric:true}).compare;
const names = async (dir, folders) => (await fs.promises.readdir(dir,{withFileTypes:true}))
    .filter(d=>folders ? d.isDirectory() : d.isFile() && d.name.endsWith('.jsonl')).map(d=>d.name).sort(compare);

export async function init(router) {
    router.use((req,res,next)=>{
        res.set('Cache-Control','private, no-store');
        res.set('X-Chat-Trimmer','1');
        res.set('X-Content-Type-Options','nosniff');
        res.set('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
        if (!req.user?.directories?.chats || !req.user.directories.backups) return res.sendStatus(403);
        next();
    });
    for (const [route,asset] of [['/manager','manager.html'],['/ui.js','ui.js'],['/ui.css','ui.css']]) {
        router.get(route,(_req,res)=>res.sendFile(path.join(here,asset)));
    }
    router.post('/action', async (req,res)=>{
        let locked;
        try {
            const dirs = req.user.directories;
            const {op,who,file,spec,version,id,confirmed} = req.body ?? {};
            if (op === 'characters') return res.json({items:await names(dirs.chats,true)});
            const folder = child(dirs.chats,who,true);
            if (op === 'files') return res.json({items:(await names(folder,false)).reverse()});
            check(typeof file === 'string' && file.endsWith('.jsonl'), '请选择单人聊天。');
            const target = child(folder,file);
            const writing = op === 'apply' || op === 'restore';
            if (writing) {
                check(confirmed === true,'请确认操作。');
                check(!busy.has(target),'正在写入，请稍后刷新。');
                busy.add(target);
                locked = target;
            }
            const chat = await readChat(target);
            const stats = {total:chat.lines.length, size:chat.bytes.length, version:chat.version};
            if (op === 'inspect') return res.json({...stats,hidden:chat.hiddenCount,special:chat.specialCount,history:history(vault(dirs,who,file))});
            check(version === chat.version,'聊天已变化，请刷新文件信息并重新预览。');
            if (op === 'preview') return res.json(plan(chat,spec).summary);
            check(writing,'未知操作。');
            const dir = vault(dirs,who,file,true);
            let out, count;
            if (op === 'restore') {
                const saved = await backupChat(dir,id);
                check(saved.version !== chat.version,'当前文件与备份相同，无需恢复。');
                out = saved.bytes;
                count = saved.lines.length;
            } else {
                const cut = plan(chat,spec);
                out = cut.build();
                count = cut.summary.kept;
            }
            const backup = commit(target,chat,out,dir);
            res.json({total:count,size:out.length,backup});
        } catch (e) {
            if (e instanceof UserError) return res.status(400).json({error:e.message});
            console.error('[chat-trimmer] 操作失败',e.code || e.name);
            res.status(500).json({error:'操作失败，请检查文件权限、文件占用和磁盘空间。请刷新后核对文件状态。'});
        } finally { if (locked) busy.delete(locked); }
    });
}
