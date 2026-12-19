export class UserError extends Error {}
export function check(cond, message) { if (!cond) throw new UserError(message); }
export const record = x => x && typeof x === 'object' && !Array.isArray(x);
export const limit = 128 * 1024 * 1024;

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

export function hiddenFlag(obj) {
    // ST 1.17 uses the same flag for /hide, system notices, comments and tools.
    const x = obj.extra;
    const special = Array.isArray(x?.tool_invocations) || x?.uses_system_ui === true ||
        x?.isSmallSys === true || (x?.type && x.type !== 'narrator') ||
        (x?.swipeable === false && obj.force_avatar && !obj.is_user);
    return obj.is_system === true ? (special ? 2 : 1) : 0;
}
