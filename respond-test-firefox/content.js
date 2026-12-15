(function () {
    if (window.__qaInstalled) return;
    window.__qaInstalled = true;

    const api = typeof browser !== 'undefined' ? browser : chrome;
    const clean = s => (s || '').replace(/\s+/g, ' ').trim();

    // Extrae el texto de un nodo ignorando nuestras propias marcas y textos ocultos de Moodle
    const txt = el => {
        if (!el) return '';
        const c = el.cloneNode(true);
        c.querySelectorAll('.qa-mark, .accesshide, .visually-hidden, script, style').forEach(e => e.remove());
        return clean(c.textContent);
    };

    let registry = new Map();
    let lastSig = '';
    let busy = false;
    let errUntil = 0;
    let timer = null;
    let observer = null;
    let debounceTimer = null;
    let cfg = { autoOrigins: [], minConf: 50, stealth: false, skipAnswered: true };

    function clearMarks() {
        document.querySelectorAll('.qa-mark').forEach(e => e.remove());
    }

    function extract() {
        registry = new Map();

        const labelsByFor = new Map();
        document.querySelectorAll('label[for]').forEach(l => labelsByFor.set(l.htmlFor, l));

        const labelOf = inp => {
            let l = inp.id ? labelsByFor.get(inp.id) : null;
            if (!l) l = inp.closest('label');
            if (!l) l = inp.closest('.r0, .r1, li, .form-check, .answer') || inp.parentElement;
            return l;
        };

        // Si la página usa estructura Moodle (.que .formulation), ignora el resto del DOM
        const formulations = [...document.querySelectorAll('.que .formulation')];
        const scopeRoots = formulations.length ? formulations : [document];

        const questions = [];
        let id = 0;

        // 1. Preguntas de selección (radio / checkbox)
        const choiceInputs = scopeRoots
        .flatMap(root => [...root.querySelectorAll('.answer input[type=radio], .answer input[type=checkbox], input[type=radio], input[type=checkbox]')])
        .filter((inp, idx, arr) =>
        arr.indexOf(inp) === idx &&
        !inp.disabled &&
        !inp.readOnly &&
        inp.value !== '-1' &&
        !/clearchoice/i.test(inp.id || '')
        );

        const groups = new Map();
        for (const i of choiceInputs) {
            const form = i.closest('.formulation') || i.closest('.que');
            const key = form ||
            (i.type === 'radio' && i.name
            ? 'n:' + i.name
            : (i.closest('fieldset, [role=group], [role=radiogroup]') || i.parentElement));
            if (!groups.has(key)) groups.set(key, { form, inputs: [] });
            groups.get(key).inputs.push(i);
        }

        for (const g of groups.values()) {
            if (g.inputs.length < 2 && g.inputs[0].type === 'radio') continue;
            if (cfg.skipAnswered && g.inputs.some(i => i.checked)) continue;

            const labels = g.inputs.map(labelOf);
            const options = labels.map(l => txt(l));
            const container = g.form ||
            g.inputs[0].closest('fieldset, [role=group], [role=radiogroup]') ||
            g.inputs[0].parentElement.parentElement;

            let stem = '';
            const stemEl = container.querySelector('.qtext, .stem, .question-text, legend');
            if (stemEl) {
                stem = txt(stemEl);
            } else {
                const clone = container.cloneNode(true);
                clone.querySelectorAll('.answer, fieldset, .qa-mark, .accesshide, .visually-hidden').forEach(e => e.remove());
                stem = clean(clone.textContent).slice(0, 1500);
            }

            if (!stem || options.every(o => !o)) continue;

            id++;
            registry.set(id, { kind: 'choice', inputs: g.inputs, labels });
            questions.push({
                id,
                kind: 'choice',
                question: stem,
                multiple: g.inputs.some(i => i.type === 'checkbox'),
                           options
            });
        }

        // 2. Preguntas de respuesta corta / texto / numérica
        const textSelector = formulations.length
        ? 'input[type=text], input[type=number], input:not([type]), textarea'
        : 'fieldset input[type=text], fieldset input[type=number], fieldset textarea, .que input[type=text], .que input[type=number], .que textarea, .question input[type=text], .question input[type=number], .question textarea';

        const textInputs = scopeRoots
        .flatMap(root => [...root.querySelectorAll(textSelector)])
        .filter((inp, idx, arr) =>
        arr.indexOf(inp) === idx &&
        ['text', 'number', 'textarea'].includes(inp.type) &&
        !inp.disabled &&
        !inp.readOnly &&
        !inp.closest('.qa-mark')
        );

        for (const inp of textInputs) {
            if (cfg.skipAnswered && inp.value.trim() !== '') continue;

            const container = inp.closest('.formulation') ||
            inp.closest('.que') ||
            inp.closest('fieldset, [role=group], .question') ||
            inp.parentElement.parentElement;

            const siblingInputs = [...container.querySelectorAll('input[type=text], input[type=number], input:not([type]), textarea')]
            .filter(x => ['text', 'number', 'textarea'].includes(x.type) && !x.disabled);

            let stem = '';
            if (siblingInputs.length > 1) {
                // Si hay varios huecos en la misma pregunta (p. ej. Cloze), indica cuál toca rellenar
                const targetIndex = siblingInputs.indexOf(inp);
                const clone = container.cloneNode(true);
                const clonedInputs = [...clone.querySelectorAll('input[type=text], input[type=number], input:not([type]), textarea')]
                .filter(x => ['text', 'number', 'textarea'].includes(x.type) && !x.disabled);
                clonedInputs.forEach((ci, idx) => {
                    const marker = document.createTextNode(idx === targetIndex ? ' [___ COMPLETAR AQUÍ ___] ' : ' [___] ');
                    ci.replaceWith(marker);
                });
                clone.querySelectorAll('.qa-mark, .accesshide, .visually-hidden, script, style').forEach(e => e.remove());
                stem = clean(clone.textContent).slice(0, 1500);
            } else {
                const stemEl = container.querySelector('.qtext, .stem, .question-text, legend');
                if (stemEl) {
                    stem = txt(stemEl);
                } else {
                    const clone = container.cloneNode(true);
                    clone.querySelectorAll('.answer, input, textarea, select, button, .qa-mark, .accesshide, .visually-hidden').forEach(e => e.remove());
                    stem = clean(clone.textContent).slice(0, 1500);
                }
            }

            if (!stem) continue;

            id++;
            registry.set(id, { kind: 'text', input: inp });
            questions.push({
                id,
                kind: 'text',
                question: stem,
                multiple: false,
                options: []
            });
        }

        return questions;
    }

    function mark(results, threshold) {
        for (const r of results || []) {
            const e = registry.get(r.id);
            if (!e) continue;

            const conf = typeof r.confidence === 'number' ? r.confidence : 0;
            const sure = conf >= threshold;

            if (e.kind === 'text') {
                const val = clean(String(r.text ?? ''));
                if (!val) continue;

                const s = document.createElement('span');
                s.className = 'qa-mark';
                s.textContent = (sure ? '\u2713 ' : '? ') + val;
                s.title = (sure ? '' : 'Confianza baja · ') + Math.round(conf * 100) + '%' +
                (r.why ? ' — ' + r.why : '') + ' (clic para rellenar)';

                if (cfg.stealth) {
                    s.style.cssText = 'display:inline-block;margin-left:6px;font:600 11px/1.2 system-ui,sans-serif;opacity:.4;color:inherit;cursor:pointer;user-select:none;';
                } else {
                    s.style.cssText = 'display:inline-block;margin-left:6px;padding:1px 6px;border-radius:5px;font:600 11px/1.3 system-ui,sans-serif;opacity:.85;cursor:pointer;user-select:none;' +
                    (sure ? 'color:#15803d;background:rgba(22,163,74,.12);' : 'color:#6b7280;background:rgba(156,163,175,.15);');
                }

                s.addEventListener('click', ev => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    e.input.focus();
                    e.input.value = val;
                    e.input.dispatchEvent(new Event('input', { bubbles: true }));
                    e.input.dispatchEvent(new Event('change', { bubbles: true }));
                });

                e.input.insertAdjacentElement('afterend', s);
                continue;
            }

            if (!Array.isArray(r.answer)) continue;
            for (const idx of r.answer) {
                const target = e.labels[idx] || e.inputs[idx];
                if (!target) continue;

                const s = document.createElement('span');
                s.className = 'qa-mark';
                s.textContent = sure ? '\u2713' : '?';
                s.title = (sure ? '' : 'Confianza baja · ') + Math.round(conf * 100) + '%' + (r.why ? ' — ' + r.why : '');

                if (cfg.stealth) {
                    s.style.cssText = 'display:inline;margin-left:5px;font:600 10px/1 system-ui,sans-serif;opacity:.35;color:inherit;user-select:none;';
                } else {
                    s.style.cssText = 'display:inline;margin-left:5px;font:700 10px/1 system-ui,sans-serif;opacity:.6;user-select:none;' +
                    'color:' + (sure ? '#16a34a' : '#9ca3af') + ';';
                }
                target.appendChild(s);
            }
        }
    }

    function status(state, text) {
        if (cfg.stealth && state !== 'err') return;
        try {
            api.runtime.sendMessage({ cmd: 'status', state, text }).catch(() => {});
        } catch (_) {}
    }

    async function process(force) {
        if (busy) return { ok: false, error: 'Ya hay una consulta en curso, espera un momento.' };
        if (!force && Date.now() < errUntil) return;

        const qs = extract();
        if (!qs.length) {
            return { ok: false, error: 'No he encontrado preguntas sin responder en esta página.' };
        }

        const sig = JSON.stringify(qs.map(q => [q.kind, q.question, q.options]));
        if (!force && sig === lastSig) return { ok: true, skipped: true };

        busy = true;
        status('work');

        try {
            const r = await api.runtime.sendMessage({ cmd: 'answer', questions: qs });
            if (!r || r.error) throw new Error((r && r.error) || 'Sin respuesta de la extensión.');

            clearMarks();
            mark(r.results, cfg.minConf / 100);
            lastSig = sig;

            const sure = r.results.filter(x => x.confidence >= cfg.minConf / 100).length;
            status('ok');
            return { ok: true, total: qs.length, sure };
        } catch (e) {
            errUntil = Date.now() + 15000;
            status('err', e.message);
            return { ok: false, error: e.message };
        } finally {
            busy = false;
        }
    }

    function scheduleCheck() {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => process(false), 600);
    }

    function applyAuto() {
        const on = Array.isArray(cfg.autoOrigins) && cfg.autoOrigins.includes(location.origin);
        if (on) {
            if (!timer) {
                process(false);
                timer = setInterval(() => process(false), 2500);
            }
            if (!observer && document.body) {
                observer = new MutationObserver(mutations => {
                    const relevant = mutations.some(m =>
                    ![...m.addedNodes, ...m.removedNodes].every(
                        n => n.nodeType === 1 && n.classList?.contains('qa-mark')
                    )
                    );
                    if (relevant) scheduleCheck();
                });
                    observer.observe(document.body, { childList: true, subtree: true });
            }
        } else {
            if (timer) {
                clearInterval(timer);
                timer = null;
            }
            if (observer) {
                observer.disconnect();
                observer = null;
            }
        }
    }

    api.storage.local.get({ autoOrigins: [], minConf: 50, stealth: false, skipAnswered: true }).then(c => {
        cfg = c;
        applyAuto();
    });

    api.storage.onChanged.addListener(ch => {
        if (ch.autoOrigins) cfg.autoOrigins = ch.autoOrigins.newValue || [];
        if (ch.minConf) cfg.minConf = ch.minConf.newValue;
        if (ch.stealth) cfg.stealth = ch.stealth.newValue;
        if (ch.skipAnswered) cfg.skipAnswered = ch.skipAnswered.newValue;
        if (ch.minConf || ch.stealth || ch.provider || ch.keys || ch.models || ch.web || ch.skipAnswered) {
            lastSig = '';
            errUntil = 0;
        }
        applyAuto();
    });

    api.runtime.onMessage.addListener(msg => {
        if (msg.cmd === 'run') {
            const hasQuestions = extract().length > 0;
            if (!hasQuestions && window !== window.top) return;
            return process(true);
        }
        if (msg.cmd === 'clear') {
            clearMarks();
            return Promise.resolve({ ok: true });
        }
    });
})();
