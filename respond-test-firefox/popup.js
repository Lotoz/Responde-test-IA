(function () {
    const api = typeof browser !== 'undefined' ? browser : chrome;
    const $ = id => document.getElementById(id);
    const PROVIDERS = ['anthropic', 'gemini', 'openai'];
    let origin = null;

    function status(text, cls) {
        const s = $('status');
        s.textContent = text;
        s.className = 'status ' + (cls || '');
    }

    function updateBadges(keys) {
        PROVIDERS.forEach(p => {
            $('badge_' + p).textContent = keys[p] ? '● Lista' : '';
        });
    }

    async function load() {
        const c = await api.storage.local.get({
            provider: 'anthropic',
            fallback: true,
            minConf: 50,
            stealth: false,
            skipAnswered: true,
            web: false,
            keys: {},
            models: {},
            openaiBase: '',
            apiKey: '',
            autoOrigins: [],
            lastError: null
        });

        const keys = { ...c.keys };
        if (c.apiKey && !keys.anthropic) keys.anthropic = c.apiKey;

        $('provider').value = c.provider;
        PROVIDERS.forEach(p => {
            $('key_' + p).value = keys[p] || '';
            $('model_' + p).value = (c.models || {})[p] || '';
        });
        updateBadges(keys);

        $('openaiBase').value = c.openaiBase || '';
        $('fallback').checked = c.fallback;
        $('minConf').value = c.minConf;
        $('stealth').checked = c.stealth;
        $('skipAnswered').checked = c.skipAnswered;
        $('web').checked = c.web;

        try {
            const [tab] = await api.tabs.query({ active: true, currentWindow: true });
            const u = new URL(tab.url);
            if (u.protocol === 'http:' || u.protocol === 'https:') {
                origin = u.origin;
                $('host').textContent = origin;
                $('auto').checked = (c.autoOrigins || []).includes(origin);
            }
        } catch (_) {}

        if (!origin) {
            $('auto').disabled = true;
            $('host').textContent = 'Esta página no admite el modo automático.';
        }

        if (c.lastError && Date.now() - c.lastError.at < 5 * 60 * 1000) {
            status('Último error: ' + c.lastError.text, 'error');
        }
    }

    async function save() {
        const keys = {};
        const models = {};
        PROVIDERS.forEach(p => {
            keys[p] = $('key_' + p).value.trim();
            models[p] = $('model_' + p).value.trim();
        });
        updateBadges(keys);

        await api.storage.local.set({
            provider: $('provider').value,
                                    fallback: $('fallback').checked,
                                    minConf: Math.min(100, Math.max(0, parseInt($('minConf').value, 10) || 0)),
                                    stealth: $('stealth').checked,
                                    skipAnswered: $('skipAnswered').checked,
                                    web: $('web').checked,
                                    keys,
                                    models,
                                    openaiBase: $('openaiBase').value.trim()
        });
    }

    document.querySelectorAll('input:not(#auto), select').forEach(el => {
        el.addEventListener('input', save);
        el.addEventListener('change', save);
    });

    $('auto').addEventListener('change', async () => {
        if (!origin) return;
        const { autoOrigins } = await api.storage.local.get({ autoOrigins: [] });
        const s = new Set(autoOrigins);
        if ($('auto').checked) s.add(origin);
        else s.delete(origin);

        await api.storage.local.set({ autoOrigins: [...s] });
        if ($('auto').checked) await api.runtime.sendMessage({ cmd: 'ensure' });
        status($('auto').checked ? 'Modo automático activado.' : 'Modo automático desactivado.');
    });

    $('run').addEventListener('click', async () => {
        await save();
        $('run').disabled = true;
        status('Analizando página…');
        try {
            const r = await api.runtime.sendMessage({ cmd: 'run' });
            if (r && r.ok) status('Hecho: ' + r.sure + ' ✓ seguras de ' + r.total + ' preguntas.', 'ok');
            else status((r && r.error) || 'Error desconocido.', 'error');
        } catch (e) {
            status('Error: ' + e.message, 'error');
        }
        $('run').disabled = false;
    });

    $('clear').addEventListener('click', async () => {
        await api.runtime.sendMessage({ cmd: 'clear' });
        status('Marcas quitadas.');
    });

    load();
})();
