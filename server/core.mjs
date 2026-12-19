import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { setImmediate as pause } from 'node:timers/promises';

export const digest = buffer => createHash('sha256').update(buffer).digest('hex');
export class UserError extends Error {}
export function check(cond, message) { if (!cond) throw new UserError(message); }
const record = x => x && typeof x === 'object' && !Array.isArray(x);
const limit = 128 * 1024 * 1024;

export function selection(spec, n, hidden) {
    check(record(spec), '请先选择保留方式。');
    const keep = new Uint8Array(n);
    if (spec.mode === 'hidden') {
        for (let i=0; i<n; i++) keep[i] = hidden[i] === 0 || (hidden[i] === 2 && spec.includeSpecial !== true) ? 1 : 0;
        check(keep.includes(0), '没有符合条件的隐藏楼层，原聊天未修改。');
        check(keep.includes(1), '所有楼层都将被移除，已停止。请先取消隐藏至少一层，或改用指定楼层。');
    } else if (spec.mode === 'recent') {
        check(Number.isSafeInteger(spec.count) && spec.count >= 1 && spec.count <= n,
            '最近楼层数必须是 1 到 ' + n + ' 的整数。');
        keep.fill(1, n - spec.count);
        if (spec.first === true) keep[0] = 1;
    } else {
        check(spec.mode === 'ranges' && typeof spec.text === 'string' && spec.text.length <= 4000, '请填写楼层范围。');
        const parts = spec.text.trim().split(/[,，、]/);
        for (const part of parts) {
            const m = part.match(/^\s*#?(\d+)\s*(?:[-~～–—至]\s*#?(\d+)\s*)?$/u);
            check(m, '楼层格式有误，例如 0, 10-20, 30。');
            const a = Number(m[1]), b = Number(m[2] ?? m[1]);
            check(a <= b && b < n, '区间不能倒序或越界，可选 #0 至 #' + (n-1) + '。');
            keep.fill(1, a, b + 1);
        }
    }
    return keep;
}

export function child(root, name, directory = false) {
    check(typeof name === 'string' && name.length > 0 && !/[\\/\0:]/.test(name) &&
        name !== '.' && name !== '..' && !/[. ]$/.test(name), '文件名不合法。');
    const file = path.join(root, name);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    check(stat && (directory ? stat.isDirectory() : stat.isFile()) && !stat.isSymbolicLink(), '文件或目录不存在，或是链接。请重新选择。');
    return file;
}

export async function readChat(file) {
    const stat = await fs.promises.lstat(file);
    check(stat.isFile() && !stat.isSymbolicLink() && stat.size <= limit, '只支持不超过 128 MiB 的普通聊天文件。');
    const bytes = await fs.promises.readFile(file);
    check(bytes.length <= limit, '文件超过 128 MiB。');
    const lines = [], hidden = [];
    let hiddenCount = 0, specialCount = 0;
    const decoder = new TextDecoder('utf-8', {fatal:true});
    let header, start = 0, num = 0, lastPause = 0;
    while (start < bytes.length) {
        let end = bytes.indexOf(10, start);
        if (end === -1) end = bytes.length;
        let stop = end;
        if (bytes[stop-1] === 13) stop--;
        const raw = bytes.subarray(start, stop);
        start = end + 1;
        num++;
        if (start - lastPause >= 2*1024*1024) { await pause(); lastPause = start; }
        let obj;
        try {
            const line = decoder.decode(raw);
            if (!line.trim()) continue;
            obj = JSON.parse(line);
        } catch { throw new UserError('第 ' + num + ' 行不是有效的 UTF-8 JSON，已停止。'); }
        if (!header) {
            check(record(obj) && !('mes' in obj) && (record(obj.chat_metadata) || 'user_name' in obj || 'character_name' in obj),
                '找不到单人聊天文件头，无法安全精简。');
            check(obj.chat_metadata == null || record(obj.chat_metadata), '聊天元数据异常。');
            header = obj;
        } else {
            check(record(obj) && typeof obj.mes === 'string', '第 ' + num + ' 行缺少消息正文，已停止。');
            lines.push(raw);
            // ST 1.17 uses the same flag for /hide, system notices, comments and tools.
            const x = obj.extra;
            const special = Array.isArray(x?.tool_invocations) || x?.uses_system_ui === true ||
                x?.isSmallSys === true || (x?.type && x.type !== 'narrator') ||
                (x?.swipeable === false && obj.force_avatar && !obj.is_user);
            const flag = obj.is_system === true ? (special ? 2 : 1) : 0;
            hidden.push(flag);
            if (flag === 1) hiddenCount++;
            if (flag === 2) specialCount++;
        }
    }
    check(lines.length > 0, '没有可保留的消息。');
    return {bytes, lines, hidden, hiddenCount, specialCount, header, version:digest(bytes), mode:stat.mode & 0o777};
}

export function plan(chat, spec) {
    const {lines} = chat;
    const keep = selection(spec, lines.length, chat.hidden);
    const spans = [], chosen = [];
    let begin;
    for (let i = 0; i < lines.length; i++) {
        if (!keep[i]) continue;
        chosen.push(lines[i]);
        if (!keep[i-1]) begin = i;
        if (!keep[i+1]) spans.push([begin,i]);
    }
    check(chosen.length > 0 && chosen.length < lines.length, '请选择至少一层保留，且不要选中全部楼层。');
    const header = structuredClone(chat.header);
    const meta = header.chat_metadata ??= {};
    meta.integrity = randomUUID();
    delete meta.lastInContextMessageId;
    delete meta.timedWorldInfo;
    const firstLine = Buffer.from(JSON.stringify(header));
    // Keep each retained JSON record untouched, including extension-specific fields.
    const size = chosen.reduce((s,l)=>s+l.length+1,firstLine.length);
    const snippet = i => {
        const m = JSON.parse(lines[i].toString('utf8'));
        return {i, who:m.is_system?'系统':m.is_user?'用户':'角色', text:m.mes.slice(0,160).replace(/\s+/g,' ').trim()};
    };
    const summary = {spans, kept:chosen.length, size, first:snippet(spans[0][0]), last:snippet(spans.at(-1)[1])};
    return {summary, build() {
        const out = Buffer.alloc(size);
        let pos = firstLine.copy(out);
        for (const row of chosen) { out[pos++] = 10; pos += row.copy(out,pos); }
        return out;
    }};
}

export function vault(dirs, who, file, create=false) {
    let dir = dirs.backups;
    for (const part of ['chat-trimmer',digest(JSON.stringify([who,file]))]) {
        if (create) {
            try { fs.mkdirSync(path.join(dir,part),{mode:0o700}); }
            catch (e) { if (e.code !== 'EEXIST') throw e; }
        } else if (!fs.existsSync(path.join(dir,part))) return null;
        dir = child(dir,part,true);
    }
    return dir;
}
const stamp = /^\d{13}-[a-f0-9]{64}\.jsonl$/;
export function history(dir) {
    if (!dir) return [];
    return fs.readdirSync(dir,{withFileTypes:true})
        .filter(d=>d.isFile() && stamp.test(d.name)).map(d=>d.name).sort().reverse()
        .map(id=>({id,time:Number(id.slice(0,13)),size:fs.statSync(child(dir,id)).size}));
}
export async function backupChat(dir,id) {
    check(dir && typeof id === 'string' && stamp.test(id), '找不到这条聊天的备份。');
    const chat = await readChat(child(dir,id));
    check(chat.version === id.slice(14,-6), '备份校验失败，已停止。');
    return chat;
}

function writeNew(file, data, mode) {
    const fd = fs.openSync(file,'wx',mode);
    try { fs.writeFileSync(fd,data); fs.fsyncSync(fd); }
    catch (e) { fs.closeSync(fd); fs.rmSync(file,{force:true}); throw e; }
    fs.closeSync(fd);
}
export function commit(file, original, out, dir) {
    const id = Date.now() + '-' + original.version + '.jsonl';
    const backup = path.join(dir,id);
    const tmp = path.join(path.dirname(file),'.trim-'+randomUUID()+'.tmp');
    check(out.length <= limit, '生成文件过大，已停止。');
    writeNew(backup,original.bytes,0o600);
    check(digest(fs.readFileSync(backup)) === original.version, '备份校验失败，原聊天未修改。');
    writeNew(tmp,out,original.mode || 0o600);
    try {
        const stat = fs.lstatSync(file);
        check(stat.isFile() && !stat.isSymbolicLink() && stat.size === original.bytes.length &&
            digest(fs.readFileSync(file)) === original.version, '聊天刚刚发生变化，请重新预览。');
        fs.renameSync(tmp,file);
    } finally { fs.rmSync(tmp,{force:true}); }
    return id;
}
