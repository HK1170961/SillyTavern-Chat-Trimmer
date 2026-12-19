import test from 'node:test';
import assert from 'node:assert/strict';
import {createBrowserClient,parseChat,planBrowser} from './browser.js';
import {currentTarget} from './panel.js';

const selected={who:'Actor.png',file:'Chat.1.jsonl'};
const messages=[
    {chat_metadata:{integrity:'abc',variables:{test:true},lastInContextMessageId:4}},
    {mes:'a',is_system:true},
    {mes:'b',is_system:true,extra:{type:'comment'}},
    {mes:'c',swipes:['c','d']},
];
const original=messages.map(m=>JSON.stringify(m)).join('\n');
const spec={mode:'hidden'};

async function setup() {
    const state={raw:original,saveCount:0,backups:[],user:'alice'};
    const archive={
        async list(){return state.backups.map((_,id)=>({id}));},
        async get(key,id){return state.backups[id];},
        async put(key,raw){if (state.full) throw Error();state.backups.push(raw);},
    };
    const client=createBrowserClient(async (path,opts)=>{
        const data=opts.body && JSON.parse(opts.body);
        if (data) assert.equal(opts.headers['X-CSRF-Token'],'mock');
        switch (path) {
            case '/csrf-token': return Response.json({token:'mock'});
            case '/api/users/me': return Response.json({handle:state.user});
            case '/api/characters/chats': return Response.json([{file_name:selected.file}]);
            case '/api/files/sanitize-filename': return Response.json({fileName:data.fileName});
            case '/api/chats/export':
                assert.equal(data.file,selected.file);
                assert.equal(data.avatar_url,selected.who);
                assert.equal(data.format,'jsonl');
                return Response.json({result:state.raw});
            case '/api/chats/save':
                assert.equal(data.file_name,'Chat.1');
                assert.equal(data.force,false);
                assert.equal(data.chat[0].chat_metadata.integrity,'abc');
                assert.equal(state.backups.at(-1),state.raw);
                state.raw=data.chat.map(m=>JSON.stringify(m)).join('\n');
                state.saveCount++;
                return Response.json({ok:true});
            default:assert.fail(path);
        }
    },archive,{characters:()=>[{avatar:selected.who}]});
    await client('characters',selected);
    await client('files',selected);
    const {version}=await client('inspect',selected);
    state.call=(op,extra={})=>client(op,{...selected,version,spec,confirmed:true,...extra});
    return state;
}

test('in-panel target, hidden filtering, ranges and protected records',()=>{
    const ctx={characterId:0,characters:[{avatar:selected.who}],chatId:'Chat.1'};
    assert.deepEqual(currentTarget(ctx),selected);
    assert.equal(currentTarget({...ctx,groupId:'group'}),null);
    const data=parseChat(original);
    assert.equal(planBrowser(data,spec).summary.kept,2);
    assert.equal(planBrowser(data,{...spec,includeSpecial:true}).summary.kept,1);
    assert.deepEqual(planBrowser(data,{mode:'ranges',text:'0,2'}).output.slice(1),[messages[1],messages[3]]);
    assert.throws(()=>parseChat(original+'\ninvalid'));
    assert.throws(()=>planBrowser(data,{mode:'recent',count:3}));
});

test('native API preview, backup, same-name save and restore without a server plugin',async()=>{
    const state=await setup();
    assert.equal((await state.call('preview')).kept,2);
    assert.equal(state.saveCount,0);
    await state.call('apply');
    assert.equal(state.backups[0],original);
    assert.deepEqual(parseChat(state.raw).slice(1),messages.slice(2));
    const {version}=await state.call('inspect');
    await state.call('restore',{version,id:0});
    assert.equal(state.raw,original);
    assert.equal(state.saveCount,2);
});

test('block unconfirmed writes, backup failures, stale files and account switches',async()=>{
    const state=await setup();
    await assert.rejects(state.call('apply',{confirmed:false}),/确认/);
    state.full=true;
    await assert.rejects(state.call('apply'),/备份/);
    state.full=false;
    state.raw+='\n';
    await assert.rejects(state.call('apply'),/变化/);
    state.user='bob';
    await assert.rejects(state.call('apply'),/账号/);
    assert.equal(state.saveCount,0);
});
