function mountTrimmer() {
    const panel = document.getElementById('extensions_settings');
    if (!panel || document.getElementById('chat-trimmer-launch')) return;
    const box = document.createElement('div');
    const btn = document.createElement('a');
    btn.className = 'menu_button menu_button_icon';
    btn.id = 'chat-trimmer-launch';
    btn.href = '/api/plugins/chat-trimmer/manager';
    btn.style.width = 'fit-content';
    const icon = document.createElement('i');
    icon.className = 'fa-solid fa-scissors';
    btn.append(icon, document.createTextNode('聊天精简'));
    btn.title = '在独立页面按楼层精简单人聊天，支持恢复备份';
    btn.addEventListener('click', async event => {
        event.preventDefault();
        const ctx = window.SillyTavern?.getContext?.();
        if (ctx?.streamingProcessor && !ctx.streamingProcessor.isFinished) {
            window.toastr?.warning('请先停止生成并保存聊天。');
            return;
        }
        try {
            const res = await fetch(btn.href, { method:'HEAD', cache:'no-store' });
            if (res.ok && res.headers.get('X-Chat-Trimmer') === '1') {
                window.location.assign(btn.href);
                return;
            }
            if (res.status === 401 || res.status === 403) {
                window.toastr?.warning('请先登录酒馆后重试。');
                return;
            }
        } catch {
            window.toastr?.error('无法连接酒馆，请检查网络后重试。');
            return;
        }
        const message = '未检测到聊天精简服务端插件。请按仓库 README 把同一仓库安装到 plugins 目录，启用 enableServerPlugins 并重启酒馆。';
        if (window.toastr) window.toastr.warning(message, '聊天精简');
        else window.alert(message);
    });
    box.append(btn);
    panel.prepend(box);
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountTrimmer, {once:true});
else mountTrimmer();
