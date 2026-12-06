const ZnaniumDownloadDialog = (() => {
    const downloading = new Set();
    let dialog, fields, ready, current, storedTheme, classicJob, resetWarning, classicNotice;
    let classicSelected = false;

    function setup(classic) {
        const host = document.createElement('div');
        host.id = 'znanium-download-dialog';
        const root = host.attachShadow({ mode: 'open' });
        const styles = classic ? ['download-dialog.css'] : ['download-dialog.css', 'legacy-warning.css'];
        const styled = Promise.all(styles.map(file => new Promise(resolve => {
            const style = document.createElement('link');
            style.rel = 'stylesheet';
            style.href = chrome.runtime.getURL(file);
            style.onload = style.onerror = resolve;
            root.append(style);
        })));
        dialog = document.createElement('dialog');
        dialog.className = 'container';
        dialog.setAttribute('aria-labelledby', 'download-title');
        dialog.innerHTML = `
            <button type="button" class="close" aria-label="Закрыть окно">×</button>
            <div class="download-controls">
            <div class="theme-toggle">
                <input type="checkbox" id="theme-switch" aria-label="Переключить тему">
                <label for="theme-switch">
                    <svg class="icon sun" viewBox="0 0 24 24" aria-hidden="true">
                        <circle cx="12" cy="12" r="5" fill="currentColor"/>
                        <path d="M12 1v3m0 16v3M1 12h3m16 0h3M4.2 4.2l2.1 2.1m11.4 11.4 2.1 2.1M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"
                              fill="none" stroke="currentColor" stroke-width="2"/>
                    </svg>
                    <svg class="icon moon" viewBox="0 0 24 24" aria-hidden="true">
                        <defs><mask id="moon-mask"><rect width="24" height="24" fill="white"/><circle cx="17" cy="10" r="8" fill="black"/></mask></defs>
                        <circle cx="12" cy="12" r="10" fill="currentColor" mask="url(#moon-mask)"/>
                    </svg>
                </label>
            </div>
            <h2 id="download-title">Скачать книгу</h2>
            ${classic ? '<p class="classic-form-note">Если читалка запросит капчу, введите её код в открывшемся окне.</p>' : ''}
            <form>
                <div class="page-range-container">
                    <div class="page-range"><label for="start-page">Со страницы</label><input id="start-page" type="number" min="1" step="1" required></div>
                    <div class="page-range"><label for="end-page">По страницу</label><input id="end-page" type="number" min="1" step="1" required></div>
                </div>
                <div class="download-format" id="app-format" ${classic ? 'hidden' : ''}>
                    <span>Формат</span>
                    <strong>PDF</strong>
                </div>
                <div class="classic-formats" ${classic ? '' : 'hidden'}>
                    <span id="classic-format-label">Формат:</span>
                    <div class="classic-format-options" role="group" aria-labelledby="classic-format-label">
                        <input id="classic-pdf" type="radio" name="classic-format" value="pdf" checked><label for="classic-pdf">PDF</label>
                        <input id="classic-epub" type="radio" name="classic-format" value="epub" aria-describedby="classic-epub-note"><label for="classic-epub">ePub</label>
                    </div>
                    <small id="classic-epub-note" hidden>У этой книги нет текстовой версии.</small>
                </div>
                <p id="classic-resume" role="status" hidden></p>
                <button id="start-download" type="submit" disabled>Начать скачивание</button>
            </form>
            <div id="progress-container" role="progressbar" aria-label="Обработка страниц" aria-valuemin="0" aria-valuemax="100" hidden>
                <div class="progress-circle">
                    <svg id="progress-ring" width="150" height="150" aria-hidden="true">
                        <circle class="progress-bg" cx="75" cy="75" r="65"/>
                        <circle id="progress-ring-circle" cx="75" cy="75" r="65"/>
                    </svg>
                    <span class="progress-text" id="progress-text">0%</span>
                </div>
            </div>
            <p id="download-loading" role="status" hidden>Получаем число страниц…</p>
            <p id="classic-error" role="status" hidden></p>
            </div>`;
        const find = id => dialog.querySelector(`#${id}`);
        fields = {
            start: find('start-page'), end: find('end-page'), themeToggle: dialog.querySelector('.theme-toggle'),
            theme: find('theme-switch'), submit: find('start-download'), loading: find('download-loading'),
            ring: find('progress-ring-circle'), progress: find('progress-container'), text: find('progress-text'),
            pdf: find('classic-pdf'), epub: find('classic-epub'), epubNote: find('classic-epub-note'),
            classicError: find('classic-error'), classicResume: find('classic-resume')
        };
        if (classic) {
            classicNotice = document.createElement('p');
            classicNotice.className = 'classic-download-notice';
            classicNotice.setAttribute('role', 'status');
            classicNotice.hidden = true;
            root.append(classicNotice);
        } else {
            resetWarning = addClassicDownloadLink(dialog, dialog.querySelector('.download-controls'));
        }
        dialog.querySelector('form').addEventListener('submit', submit);
        dialog.querySelector('.close').addEventListener('click', () => dialog.close());
        dialog.addEventListener('close', () => {
            if (dialog.open) return;
            const trigger = current?.captchaPage == null ? current?.trigger : null;
            current = null;
            showProgress(null);
            trigger?.focus({ preventScroll: true });
        });
        dialog.addEventListener('click', event => {
            if (event.target !== dialog) return;
            const rect = dialog.getBoundingClientRect();
            if (event.clientX < rect.left || event.clientX >= rect.right ||
                event.clientY < rect.top || event.clientY >= rect.bottom) dialog.close();
        });
        for (const type of ['click', 'keydown', 'keyup', 'pointerdown', 'pointerup', 'wheel', 'touchmove']) {
            host.addEventListener(type, event => event.stopPropagation());
        }
        fields.start.addEventListener('input', validate);
        fields.end.addEventListener('input', validate);
        fields.pdf.addEventListener('change', validate);
        fields.epub.addEventListener('change', validate);
        fields.theme.addEventListener('change', () => {
            const theme = fields.theme.checked ? 'dark' : 'light';
            setTheme(theme);
            chrome.storage.local.set({ theme }).catch(console.warn);
        });
        chrome.storage.onChanged.addListener((changes, area) => {
            if (area === 'local' && changes.theme) setTheme(changes.theme.newValue);
        });
        root.append(dialog);
        document.body.append(host);
        ready = Promise.all([styled, chrome.storage.local.get('theme').catch(() => ({}))])
            .then(([, data]) => setTheme(data.theme));
    }

    function setTheme(theme) {
        storedTheme = theme;
        const inReader = location.pathname.startsWith('/reader/');
        fields.themeToggle.hidden = inReader;
        const activeTheme = theme ?? (!inReader && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
        fields.theme.checked = activeTheme === 'dark';
        dialog.classList.toggle('dark-theme', fields.theme.checked);
    }

    function validate() {
        const start = fields.start.valueAsNumber, end = fields.end.valueAsNumber;
        const ordered = !Number.isFinite(start) || !Number.isFinite(end) || start <= end;
        const valid = !fields.start.disabled && ordered &&
            fields.start.validity.valid && fields.end.validity.valid;
        fields.submit.disabled = !valid;
        fields.start.setAttribute('aria-invalid', String(!fields.start.disabled && (!ordered || !fields.start.validity.valid)));
        fields.end.setAttribute('aria-invalid', String(!fields.end.disabled && (!ordered || !fields.end.validity.valid)));
        if (current?.classic) {
            const checkpoint = current.details?.checkpoint;
            const format = fields.epub.checked ? 'epub' : 'pdf';
            const canResume = valid && checkpoint?.saved > 0 &&
                checkpoint.start === start && checkpoint.end === end && checkpoint.format === format;
            fields.classicResume.hidden = !canResume;
            fields.classicResume.textContent = canResume ? `Сохранено ${checkpoint.saved} из ${end - start + 1} стр.` : '';
            fields.submit.textContent = canResume ? 'Продолжить скачивание' : 'Начать скачивание';
        }
        return valid;
    }

    function updateAvailability() {
        fields.start.disabled = fields.end.disabled = !current.details || downloading.has(current.key);
        fields.pdf.disabled = fields.start.disabled;
        fields.epub.disabled = fields.start.disabled || !current.details?.epub;
        validate();
    }

    function showProgress(value) {
        fields.progress.hidden = value == null;
        value ??= 0;
        fields.progress.setAttribute('aria-valuenow', value);
        fields.ring.style.strokeDashoffset = 408 * (1 - value / 100);
        fields.text.textContent = value === 100 ? 'Загрузка завершена' : `${value}%`;
    }

    function render() {
        const { details, loading, classic } = current;
        const range = current.range ?? details?.checkpoint;
        fields.start.max = fields.end.max = details?.totalPages ?? '';
        fields.start.value = range?.start ?? 1;
        fields.end.value = range?.end ?? details?.totalPages ?? '';
        fields.epub.checked = range?.format === 'epub';
        fields.pdf.checked = !fields.epub.checked;
        fields.epubNote.hidden = !details || details.epub;
        fields.loading.hidden = !loading;
        fields.classicError.hidden = true;
        if (classic) showProgress(current.progress);
        updateAvailability();
    }

    async function open({ key, trigger, load, download, classic = false }) {
        if (!dialog) setup(classic);
        if (classicJob?.captchaPage != null) return true;
        if (dialog.open && current?.key === key) return true;
        const session = classicJob?.key === key ? classicJob : { key, download, classic, loading: true };
        session.trigger = trigger;
        current = session;
        await ready;
        if (current !== session) return false;
        setTheme(storedTheme);
        showProgress(null);
        resetWarning?.();
        if (classic) showClassicNotice('');
        render();
        if (!dialog.open) dialog.showModal();
        if (!session.details) loadDetails(session, load);
        return true;
    }

    async function loadDetails(session, load) {
        try {
            session.details = await load();
        } catch (error) {
            console.error(error);
        }
        session.loading = false;
        if (current === session && dialog.open) {
            render();
            if (session.details) fields.start.focus({ preventScroll: true });
            else if (session.classic) showClassicError('Не удалось определить страницы книги. Обновите вкладку читалки.');
        }
    }

    function showClassicNotice(message) {
        classicNotice.textContent = message;
        classicNotice.hidden = !message;
    }

    function showClassicError(message) {
        if (dialog.open) {
            fields.classicError.textContent = message;
            fields.classicError.hidden = false;
        } else {
            showClassicNotice(message);
        }
    }

    function showCaptcha(session, page) {
        session.captchaPage = page;
        if (page == null) {
            showClassicNotice('');
            return;
        }
        if (current === session && dialog.open) dialog.close();
        showClassicNotice(`Введите код в читалке. Скачивание продолжится со страницы ${page}.`);
        requestAnimationFrame(() => document.querySelector('#modal-reader-captcha2 #captcha-get-code')?.focus());
    }

    async function submit(event) {
        event.preventDefault();
        if (!validate()) return;
        const session = current;
        const range = {
            start: fields.start.valueAsNumber,
            end: fields.end.valueAsNumber,
            format: session.classic && fields.epub.checked ? 'epub' : 'pdf'
        };
        if (session.classic) {
            classicSelected = true;
            classicJob = session;
            session.range = range;
            session.progress = 0;
            fields.classicError.hidden = true;
        }
        downloading.add(session.key);
        updateAvailability();
        showProgress(0);
        let visibleProgress = 0;
        try {
            await session.download(session.details, range, (value, checkpoint) => {
                if (session.classic) {
                    session.progress = value;
                    if (checkpoint) session.details.checkpoint = checkpoint;
                }
                if (value === visibleProgress) return;
                visibleProgress = value;
                if (current === session && dialog.open) showProgress(value);
            }, page => showCaptcha(session, page));
            if (session.classic) {
                classicSelected = false;
                session.details.checkpoint = null;
            }
            if (current === session && dialog.open) showProgress(100);
        } catch (error) {
            console.error(error);
            if (current === session && dialog.open) showProgress(null);
            if (session.classic) showClassicError('Скачивание прервалось. Проверьте доступ к странице и попробуйте снова.');
        } finally {
            downloading.delete(session.key);
            if (classicJob === session) {
                classicJob = null;
                session.range = null;
                session.progress = null;
                if (session.captchaPage != null && dialog.open) showClassicNotice('');
            }
            if (current?.key === session.key && dialog.open) updateAvailability();
        }
    }

    return {
        open,
        get isOpen() { return Boolean(dialog?.open); },
        get classicSelected() { return classicSelected; },
        get waitingForCaptcha() { return classicJob?.captchaPage != null; }
    };
})();
