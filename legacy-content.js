let classicBridge;

async function classicCheckpoint(command, payload) {
    try {
        const reply = await chrome.runtime.sendMessage({ action: 'classicCheckpoint', command, ...payload });
        return reply?.data ?? null;
    } catch (error) {
        console.warn('Сохранённые страницы недоступны.', error);
        return null;
    }
}

function installClassicBridge() {
    if (!classicBridge) {
        classicBridge = new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = chrome.runtime.getURL('legacy-reader.js');
            script.onload = () => {
                script.remove();
                resolve();
            };
            script.onerror = () => {
                script.remove();
                classicBridge = null;
                reject(new Error('Не удалось подключиться к старой читалке.'));
            };
            (document.head || document.documentElement).append(script);
        });
    }
    return classicBridge;
}

function requestClassicPage(bookId, page, format, onCaptcha) {
    return new Promise((resolve, reject) => {
        const requestId = crypto.randomUUID();
        let timer;

        function settle(callback, value) {
            clearTimeout(timer);
            window.removeEventListener('message', receive);
            callback(value);
        }

        function waitForPage() {
            timer = setTimeout(() => {
                settle(reject, new Error(`Читалка не ответила на запрос страницы ${page}.`));
            }, 25000);
        }

        function receive(event) {
            const data = event.data;
            if (event.source !== window || event.origin !== location.origin ||
                data?.action !== 'classicBookPageResult' || data.requestId !== requestId) return;
            if (data.type === 'captcha') {
                clearTimeout(timer);
                onCaptcha(data.waiting ? page : null);
                if (!data.waiting) waitForPage();
            } else if (data.type === 'page') {
                settle(resolve, data.xml);
            } else if (data.type === 'error') {
                const error = new Error(data.message);
                error.retryable = data.retryable === true;
                settle(reject, error);
            }
        }

        window.addEventListener('message', receive);
        waitForPage();
        window.postMessage({ action: 'getClassicBookPage', requestId, bookId, page, format }, location.origin);
    });
}

async function loadClassicPage(bookId, page, format, onCaptcha) {
    for (let attempt = 1; ; attempt++) {
        let xml;
        try {
            xml = await requestClassicPage(bookId, page, format, onCaptcha);
        } catch (error) {
            if (!error.retryable || attempt === 3) throw error;
            await new Promise(resolve => setTimeout(resolve, 1500 * attempt));
            continue;
        }
        const parsed = new DOMParser().parseFromString(xml, 'application/xml');
        const content = parsed.querySelector(format === 'epub' ? 'page_text' : 'bookpage')?.textContent.trim();
        if (content == null || (format === 'pdf' && !content)) {
            throw new Error(`Читалка не вернула ${format === 'epub' ? 'текст' : 'изображение'} страницы ${page}.`);
        }
        return content;
    }
}

async function loadClassicBook(bookId) {
    const totalPages = Number.parseInt(document.querySelector('.dark-text.number-all-page')?.textContent, 10);
    if (!Number.isSafeInteger(totalPages) || totalPages < 1) throw new Error('В читалке не найдено число страниц.');
    const epub = Boolean(document.querySelector('[data-open-modal="text"]'));
    const checkpoint = await classicCheckpoint('recent', { totalPages, epub });
    return {
        totalPages,
        title: document.querySelector('p.book__name a')?.textContent.trim() || 'Книга',
        epub, checkpoint
    };
}

async function loadClassicMetadata(bookId) {
    const response = await fetch(`/catalog/document?id=${bookId}`, {
        signal: AbortSignal.timeout?.(8000)
    });
    if (!response.ok) return {};
    const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
    const author = doc.querySelector('.book-link.qa_booklist_autors a')?.textContent.trim();
    function tocItems(container) {
        if (!container) return [];
        return Array.from(container.querySelectorAll(':scope > .book-single__header-item')).flatMap(item => {
            const title = item.querySelector('.title')?.textContent.trim();
            const page = Number.parseInt(item.querySelector('.page-number')?.textContent, 10);
            const subitems = tocItems(item.querySelector(':scope > .subitems'));
            return title && Number.isSafeInteger(page) ? [{ title, page, subitems }] : subitems;
        });
    }
    return { author, toc: tocItems(doc.querySelector('.book-single__headers-wrap')) };
}

async function downloadClassicBook(bookId, { title, totalPages }, { start, end, format }, onProgress, onCaptcha) {
    const isEpub = format === 'epub';
    const key = document.getElementById('render-ver')?.value.split(':')[0];
    const range = { start, end, format };
    const checkpoint = await classicCheckpoint('begin', range);
    const checkpointRef = checkpoint && { ...range, jobId: checkpoint.id };
    let canSave = Boolean(checkpointRef);
    const { author, toc } = await loadClassicMetadata(bookId).catch(() => ({}));
    const worker = await createZnaniumDownloadWorker(true);
    try {
        await sendZnaniumWorkerMessage(worker, {
            action: isEpub ? 'initClassicEPUB' : 'initClassicPDF',
            bookId, bookTitle: title, author, toc
        });
        for (let page = start; page <= end; page++) {
            const cached = checkpoint && page <= checkpoint.lastSaved
                ? await classicCheckpoint('read', { ...checkpointRef, page })
                : null;
            let content = cached?.content;
            const svgKey = cached?.svgKey ?? key;
            if (!cached) {
                if (!isEpub && !key) throw new Error('Не найден ключ для SVG.');
                await installClassicBridge();
                content = await loadClassicPage(bookId, page, format, onCaptcha);
            }
            await sendZnaniumWorkerMessage(worker, isEpub
                ? { action: 'addClassicEPUBPage', page, text: content }
                : { action: 'addClassicPDFPage', svg: content, key: svgKey });
            let saved = null;
            if (canSave && !cached) {
                saved = await classicCheckpoint('write', { ...checkpointRef, page, content, svgKey: isEpub ? undefined : svgKey });
                canSave = Boolean(saved);
            }
            onProgress(Math.min(99, Math.floor((page - start + 1) / (end - start + 1) * 100)), saved);
        }
        const result = await sendZnaniumWorkerMessage(worker, {
            action: isEpub ? 'finalizeClassicEPUB' : 'finalizePDF'
        });
        const name = formatZnaniumBookTitle(title, author);
        saveZnaniumBook(result, start === 1 && end === totalPages ? name : `${name} (стр. ${start}–${end})`, format);
        if (checkpointRef) await classicCheckpoint('finish', checkpointRef);
    } finally {
        worker.terminate();
    }
}

function openClassicDownload(trigger) {
    const bookId = classicBookId(new URL(location.href));
    if (!bookId) return false;
    if (ZnaniumDownloadDialog.waitingForCaptcha) {
        document.querySelector('#modal-reader-captcha2 #captcha-get-code')?.focus();
        return true;
    }
    return ZnaniumDownloadDialog.open({
        key: bookId,
        trigger,
        classic: true,
        load: () => loadClassicBook(bookId),
        download: (details, range, progress, captcha) => downloadClassicBook(bookId, details, range, progress, captcha)
    });
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.action !== 'openClassicDownloadDialog') return;
    if (message.bookId !== classicBookId(new URL(location.href)) ||
        (message.onlyWhenSelected && !ZnaniumDownloadDialog.classicSelected)) {
        sendResponse({ opened: false });
        return;
    }
    const trigger = document.getElementById('znanium-app-reader-link');
    Promise.resolve(openClassicDownload(trigger)).then(
        opened => sendResponse({ opened, waitingForCaptcha: ZnaniumDownloadDialog.waitingForCaptcha }),
        () => sendResponse({ opened: false })
    );
    return true;
});
