const api = typeof browser !== 'undefined' ? browser : chrome;

const PROVIDERS = ['anthropic', 'gemini', 'openai'];
const NAMES = { anthropic: 'Claude', gemini: 'Gemini', openai: 'OpenAI-compatible' };
const DEFAULT_MODELS = {
    anthropic: 'claude-sonnet-5-5',
    gemini: 'gemini-flash-latest',
    openai: 'gpt-4o-mini'
};
const cache = new Map();

const SYSTEM = `Eres un experto que resuelve preguntas de cuestionario. Recibirás un array JSON de preguntas; cada una tiene "id", "tipo" ("test" o "texto"), "pregunta" y, si es de tipo "test", "multiple" (true si pueden ser correctas varias opciones) y "opciones" [{i, t}].
Reglas de puntuación: acierto +1, fallo -1, en blanco 0.
- Si "tipo" es "test": elige los índices i más correctos (todos los correctos si "multiple" es true). Fíjate en matices como "siempre", "nunca", "excepto" o "no es".
- Si "tipo" es "texto": escribe la respuesta exacta, breve y directa que iría en la casilla (una palabra, cifra, comando o frase corta, sin explicaciones).
Devuelve SOLO un array JSON, sin texto adicional ni bloques de código, con un objeto por pregunta:
{"id": <id>, "answer": [<índices i si es test, o [] si es texto>], "text": "<respuesta corta si es texto, o '' si es test>", "confidence": <0 a 1, probabilidad calibrada de acertar>, "why": "<máx. 15 palabras>"}`;

const chunk = (a, n) => {
    const o = [];
    for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n));
    return o;
};

async function getCfg() {
    const raw = await api.storage.local.get({
        provider: 'anthropic',
        fallback: true,
        minConf: 50,
        web: false,
        keys: {},
        models: {},
        openaiBase: 'https://api.openai.com/v1',
        apiKey: ''
    });
    const keys = { anthropic: '', gemini: '', openai: '', ...raw.keys };
    if (raw.apiKey && !keys.anthropic) keys.anthropic = raw.apiKey;
    const models = { ...DEFAULT_MODELS };
    for (const p of PROVIDERS) {
        if (raw.models && raw.models[p]) models[p] = raw.models[p];
    }
    return {
        provider: PROVIDERS.includes(raw.provider) ? raw.provider : 'anthropic',
        fallback: raw.fallback,
        minConf: raw.minConf,
        web: raw.web,
        keys,
        models,
        openaiBase: raw.openaiBase || 'https://api.openai.com/v1'
    };
}

const payloadOf = qs => JSON.stringify(qs.map(q => (
    q.kind === 'text'
    ? { id: q.id, tipo: 'texto', pregunta: q.question }
    : { id: q.id, tipo: 'test', pregunta: q.question, multiple: q.multiple, opciones: q.options.map((t, i) => ({ i, t })) }
)));

function parseResults(text) {
    let arr = null;
    const trimmed = (text || '').trim();
    try {
        const direct = JSON.parse(trimmed);
        arr = Array.isArray(direct) ? direct : (direct && typeof direct === 'object' ? [direct] : null);
    } catch (_) {
        const m = trimmed.match(/\[\s*\{[\s\S]*\}\s*\]/);
        if (m) arr = JSON.parse(m[0]);
    }
    if (!arr) throw new Error('La IA no devolvió un JSON válido.');

    return arr
    .filter(r => r && (Array.isArray(r.answer) || typeof r.text === 'string'))
    .map(r => {
        let c = Number(r.confidence);
        if (!isFinite(c)) c = 0;
        if (c > 1) c = c / 100;

        const rawAns = Array.isArray(r.answer) ? r.answer : [];
        const numAns = rawAns
        .filter(x => typeof x === 'number' || /^\d+$/.test(String(x)))
        .map(Number)
        .filter(n => Number.isInteger(n));
        const fallbackText = rawAns.find(x => typeof x === 'string' && !/^\d+$/.test(x)) || '';
        const textVal = (typeof r.text === 'string' && r.text.trim()) ? r.text.trim() : fallbackText.trim();

        return {
            id: r.id,
            answer: numAns,
            text: textVal,
            confidence: Math.min(1, Math.max(0, c)),
         why: r.why || ''
        };
    });
}

async function failIfBad(res) {
    if (!res.ok) {
        const t = await res.text();
        throw new Error('HTTP ' + res.status + ' ' + t.slice(0, 160));
    }
    return res.json();
}

const CALL = {
    async anthropic(cfg, qs) {
        const body = {
            model: cfg.models.anthropic,
            max_tokens: 4096,
            system: SYSTEM,
            messages: [{ role: 'user', content: payloadOf(qs) }]
        };
        if (cfg.web) body.tools = [{ type: 'web_search_20250305', name: 'web_search', max_uses: 5 }];

        const data = await failIfBad(await fetch('https://api.anthropic.com/v1/messages', {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'x-api-key': cfg.keys.anthropic,
                'anthropic-version': '2023-06-01',
                'anthropic-dangerous-direct-browser-access': 'true'
            },
            body: JSON.stringify(body)
        }));
        const text = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n');
        return parseResults(text);
    },

    async gemini(cfg, qs) {
        const model = cfg.models.gemini.replace(/^(models|google)\//, '');
        const body = {
            systemInstruction: { parts: [{ text: SYSTEM }] },
            contents: [{ role: 'user', parts: [{ text: payloadOf(qs) }] }],
            generationConfig: { temperature: 0 }
        };
        if (cfg.web) body.tools = [{ google_search: {} }];
        else body.generationConfig.responseMimeType = 'application/json';

        const data = await failIfBad(await fetch(
            'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent',
                                                 {
                                                     method: 'POST',
                                                     headers: {
                                                         'content-type': 'application/json',
                                                         'x-goog-api-key': cfg.keys.gemini
                                                     },
                                                     body: JSON.stringify(body)
                                                 }
        ));
        const parts = (data.candidates?.[0]?.content?.parts) || [];
        return parseResults(parts.map(p => p.text || '').join('\n'));
    },

    async openai(cfg, qs) {
        let base = cfg.openaiBase.replace(/\/+$/, '');
        if (/^https:\/\/openrouter\.ai\/(?!api\/v1)/.test(base)) base = 'https://openrouter.ai/api/v1';
            const data = await failIfBad(await fetch(base + '/chat/completions', {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    'authorization': 'Bearer ' + cfg.keys.openai
                },
                body: JSON.stringify({
                    model: cfg.models.openai,
                    messages: [
                        { role: 'system', content: SYSTEM },
                        { role: 'user', content: payloadOf(qs) }
                    ]
                })
            }));
            const msg = data.choices?.[0]?.message;
            return parseResults(msg ? msg.content : '');
    }
};

async function askProviders(cfg, qs) {
    const others = PROVIDERS.filter(p => p !== cfg.provider && cfg.keys[p]);
    const list = cfg.fallback
    ? [cfg.provider, ...others].filter(p => cfg.keys[p])
    : (cfg.keys[cfg.provider] ? [cfg.provider] : []);

    if (!list.length) {
        throw new Error('Falta la API key de ' + NAMES[cfg.provider] + ' en los ajustes.');
    }

    const errs = [];
    for (const p of list) {
        try {
            return await CALL[p](cfg, qs);
        } catch (e) {
            errs.push(NAMES[p] + ': ' + e.message);
        }
    }
    throw new Error(errs.join(' | '));
}

async function answer(questions) {
    const cfg = await getCfg();
    const out = [];
    const todo = [];

    for (const q of questions) {
        const k = JSON.stringify([cfg.provider, cfg.models[cfg.provider], cfg.web, q.kind, q.question, q.options, q.multiple]);
        if (cache.has(k)) out.push({ ...cache.get(k), id: q.id });
        else todo.push({ q, k });
    }

    if (todo.length) {
        const parts = await Promise.all(chunk(todo, 10).map(b => askProviders(cfg, b.map(x => x.q))));
        const byId = new Map(parts.flat().map(r => [r.id, r]));
        for (const { q, k } of todo) {
            const r = byId.get(q.id);
            if (!r) continue;
            cache.set(k, { answer: r.answer, text: r.text || '', confidence: r.confidence, why: r.why });
            out.push(r);
        }
    }
    return out;
}

async function ensure(tabId) {
    try {
        if (api.scripting) {
            await api.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content.js'] });
        } else {
            await api.tabs.executeScript(tabId, { file: 'content.js', allFrames: true });
        }
    } catch (_) {}
}

async function activeTab() {
    const [tab] = await api.tabs.query({ active: true, currentWindow: true });
    return tab;
}

async function setBadge(tabId, state) {
    const badgeApi = api.action || api.browserAction;
    const map = { work: ['…', '#6b7280'], ok: ['✓', '#16a34a'], err: ['!', '#dc2626'] };
    const [text, color] = map[state] || ['', '#6b7280'];
    try {
        await badgeApi.setBadgeText({ text, tabId });
        await badgeApi.setBadgeBackgroundColor({ color, tabId });
    } catch (_) {}
}

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.cmd === 'answer') {
        answer(msg.questions)
        .then(results => sendResponse({ results }))
        .catch(e => sendResponse({ error: e.message }));
        return true;
    }
    if (msg.cmd === 'status') {
        const tabId = sender.tab && sender.tab.id;
        if (tabId != null) {
            setBadge(tabId, msg.state);
            if (msg.state === 'err') api.storage.local.set({ lastError: { text: msg.text, at: Date.now() } });
        }
        return false;
    }
    if (msg.cmd === 'ensure') {
        activeTab().then(t => t && ensure(t.id)).then(() => sendResponse({ ok: true }));
        return true;
    }
    if (msg.cmd === 'run') {
        (async () => {
            const tab = await activeTab();
            await ensure(tab.id);
            try {
                const r = await api.tabs.sendMessage(tab.id, { cmd: 'run' });
                sendResponse(r || { ok: false, error: 'No se encontraron preguntas en esta página.' });
            } catch (e) {
                sendResponse({ ok: false, error: 'No puedo leer esta página.' });
            }
        })();
        return true;
    }
    if (msg.cmd === 'clear') {
        (async () => {
            const tab = await activeTab();
            await ensure(tab.id);
            try {
                await api.tabs.sendMessage(tab.id, { cmd: 'clear' });
            } catch (_) {}
            await setBadge(tab.id, '');
            sendResponse({ ok: true });
        })();
        return true;
    }
});
