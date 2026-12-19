import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { readChat, plan, commit, backupChat, history, child, vault, selection } from '../server/core.mjs';
import { info, init } from '../server/index.mjs';

function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(),'st-chat-trimmer-'));
    t.after(()=>fs.rmSync(root,{force:true,recursive:true}));
    const dirs = {chats:path.join(root,'chats'),backups:path.join(root,'backups')};
    const who='Example', file='Demo.jsonl';
    fs.mkdirSync(dirs.backups);
    fs.mkdirSync(path.join(dirs.chats,who),{recursive:true});
    const target=path.join(dirs.chats,who,file);
    const rows=[
        {chat_metadata:{integrity:'original',sheets:{key:'demo'},variables:{turn:4}}},
        {mes:'a',is_user:false,is_system:true},
        {mes:'b',is_user:true},
        {mes:'c',is_system:true,extra:{type:'comment'}},
        {mes:'d',is_system:true,extra:{tool_invocations:[{}]}},
        {mes:'e',is_user:true,is_system:true},
        {mes:'f',is_system:false,swipes:['f','g'],extra:{nested:[1,2]}},
    ];
    const bytes=Buffer.from(rows.map(x=>JSON.stringify(x)).join('\r\n')+'\r\n');
    fs.writeFileSync(target,bytes);
    return {target,dirs,who,file,bytes};
}

test('root entries for both SillyTavern loaders',async()=>{
    const read=name=>JSON.parse(fs.readFileSync(new URL('../'+name,import.meta.url)));
    const manifest=read('manifest.json'), pkg=read('package.json');
    assert.equal(pkg.version,manifest.version);
    assert.ok(fs.existsSync(new URL('../'+manifest.js,import.meta.url)));
    assert.equal((await import('../'+pkg.main)).info.id,info.id);
    assert.equal(typeof init,'function');
});

test('native hidden flag, omitted flag, comment and tool protection, exact recovery',async t=>{
    const {target,dirs,who,file,bytes}=fixture(t);
    const chat=await readChat(target);
    const p=plan(chat,{mode:'hidden'});
    assert.deepEqual(p.summary.spans,[[1,3],[5,5]]);
    assert.deepEqual(plan(chat,{mode:'hidden',includeSpecial:true}).summary.spans,[[1,1],[5,5]]);
    assert.ok(fs.readFileSync(target).equals(bytes));
    const dir=vault(dirs,who,file,true);
    const id=commit(target,chat,p.build(),dir);
    const cut=await readChat(target);
    assert.deepEqual(cut.lines,[1,2,3,5].map(i=>chat.lines[i]));
    assert.deepEqual(cut.header.chat_metadata.sheets,chat.header.chat_metadata.sheets);
    assert.notEqual(cut.header.chat_metadata.integrity,'original');
    assert.equal(cut.bytes.length,p.summary.size);
    const saved=await backupChat(dir,id);
    commit(target,cut,saved.bytes,dir);
    assert.equal(history(dir).length,2);
    assert.ok(fs.readFileSync(target).equals(bytes));
});

test('inclusive ranges, recent messages, optional opening, no empty or unchanged result',async t=>{
    const {target}=fixture(t);
    const chat=await readChat(target);
    assert.deepEqual(plan(chat,{mode:'ranges',text:'4，#0-#1,1-2'}).summary.spans,[[0,2],[4,4]]);
    assert.deepEqual(plan(chat,{mode:'recent',count:2,first:true}).summary.spans,[[0,0],[4,5]]);
    for (const text of ['','2-1','6','0-5','3,,4','1.2']) assert.throws(()=>plan(chat,{mode:'ranges',text}));
    for (const flags of [[1,1],[0,0]]) assert.throws(()=>selection({mode:'hidden'},2,flags));
});

test('reject unsafe paths, concurrent change, corrupt backup and invalid input',async t=>{
    const {target,dirs,who,file}=fixture(t);
    const chat=await readChat(target);
    assert.throws(()=>child(dirs.chats,'..',true));
    const dir=vault(dirs,who,file,true);
    fs.appendFileSync(target,'{"mes":"new"}\n');
    assert.throws(()=>commit(target,chat,plan(chat,{mode:'hidden'}).build(),dir),/变化/);
    assert.equal((await readChat(target)).lines.length,7);
    const id=history(dir)[0].id;
    fs.appendFileSync(path.join(dir,id),'\n');
    await assert.rejects(backupChat(dir,id),/校验失败/);
    fs.appendFileSync(target,'{broken');
    await assert.rejects(readChat(target),/JSON/);
});
