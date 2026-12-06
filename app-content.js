(() => {
    const API_ROOT = 'https://api.znanium.ru/content/v1';
    const BATCH_SIZE = 20;
    const BUTTON_CLASS = 'znanium-pdf-download';

    function sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    function readAuth() {
        const token = localStorage.getItem('accessToken');
        if (!token) throw new Error('Войдите в свой аккаунт в веб-приложении Знаниума.');

        let userId = null;
        try {
            userId = JSON.parse(localStorage.getItem('znaniumUserProfile') || 'null')?.user_id;
        } catch {}
        if (!userId) {
            const stored = Number(localStorage.getItem('znaniumUserId'));
            if (Number.isFinite(stored) && stored > 0) userId = stored;
        }
        if (!userId) throw new Error('Не удалось определить пользователя Znanium');

        return { token, userId };
    }

    async function apiFetch(path, token, { retries = 3 } = {}) {
        let lastError;
        for (let attempt = 1; attempt <= retries; attempt++) {
            try {
                const response = await fetch(API_ROOT + path, {
                    headers: {
                        Authorization: `Bearer ${token}`,
                        Accept: '*/*'
                    }
                });
                if (response.status === 401 || response.status === 403) {
                    throw new Error('Сессия Znanium истекла. Обновите страницу и попробуйте снова.');
                }
                if (response.status === 429) {
                    throw new Error('Знаниум ограничил загрузку. Попробуйте позже.');
                }
                if (!response.ok) {
                    throw new Error(`Znanium API вернул ${response.status}`);
                }
                return response;
            } catch (error) {
                lastError = error;
                const message = String(error?.message || '');
                if (message.startsWith('Сессия') || message.startsWith('Знаниум ограничил')) {
                    throw error;
                }
                if (attempt < retries) await sleep(1500 * attempt);
            }
        }
        throw lastError;
    }

    async function loadBook(bookId, titleHint) {
        const { token } = readAuth();
        const [reader, info] = await Promise.all([
            apiFetch(`/reader/${bookId}`, token).then(response => response.json()),
            apiFetch(`/document/${bookId}`, token).then(response => response.json()).catch(() => null)
        ]);
        if (reader.subscribed === false) throw new Error('Книга недоступна по подписке.');
        if (reader.banned) throw new Error('Книга заблокирована.');

        const readerPages = Number(reader.total_pages);
        const totalPages = Number.isSafeInteger(readerPages) && readerPages > 0 ? readerPages : Number(info?.pages);
        if (!Number.isSafeInteger(totalPages) || totalPages < 1) {
            throw new Error('Не удалось определить число страниц.');
        }
        const people = Array.isArray(info?.authors) ? info.authors : [];
        const firstAuthor = people.find(person => person?.name && person.role === 'Первый автор') ||
            people.find(person => person?.name && (!person.role || person.role === 'Автор')) ||
            info?.authors_grouped?.Автор?.[0];
        const author = firstAuthor?.name?.trim();
        return { totalPages, title: titleHint || info?.title || reader.title || 'Книга', author };
    }

    async function downloadBookPDF(bookId, { title, author, totalPages }, { start, end }, onProgress) {
        const { token, userId } = readAuth();
        const worker = await createZnaniumDownloadWorker();
        try {
            await sendZnaniumWorkerMessage(worker, {
                action: 'initAppPDF',
                bookTitle: title,
                author
            });

            let nextFrom = start;
            while (nextFrom <= end) {
                const count = Math.min(BATCH_SIZE, end - nextFrom + 1);
                const batchResponse = await apiFetch(
                    `/pages-batch/${bookId}/${nextFrom}?count=${count}`,
                    token
                );
                const buffer = await batchResponse.arrayBuffer();

                const result = await sendZnaniumWorkerMessage(
                    worker,
                    {
                        action: 'addAppBatchPDF',
                        buffer,
                        userId,
                        documentId: Number(bookId),
                        from: nextFrom,
                        to: nextFrom + count - 1
                    },
                    ({ page }) => onProgress(Math.min(99, Math.floor((page - start + 1) / (end - start + 1) * 100)))
                );

                const next = Number(result?.pageTo) + 1;
                if (!Number.isSafeInteger(next) || next <= nextFrom || next > nextFrom + count) {
                    throw new Error('Сервер вернул неверный интервал страниц.');
                }
                nextFrom = next;
            }

            const result = await sendZnaniumWorkerMessage(worker, { action: 'finalizePDF' });
            const bookName = formatZnaniumBookTitle(title, author);
            const filename = start === 1 && end === totalPages ? bookName : `${bookName} (стр. ${start}–${end})`;
            saveZnaniumBook(result, filename);
        } finally {
            worker.terminate();
        }
    }

    function bookIdFor(actions) {
        const href = actions.closest('.app__book')?.querySelector('a[href*="/reader/"]')?.getAttribute('href');
        return href?.match(/\/reader\/(\d+)/)?.[1] ?? null;
    }

    function readerBookId() {
        return location.pathname.match(/^\/reader\/(\d+)\/?$/)?.[1];
    }

    function openBook({ bookId, title }, trigger) {
        return ZnaniumDownloadDialog.open({
            key: bookId,
            trigger,
            load: () => loadBook(bookId, title),
            download: (details, range, onProgress) => downloadBookPDF(bookId, details, range, onProgress)
        });
    }

    function createButton(className, getBook) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `${className} ${BUTTON_CLASS}`;
        button.textContent = 'Скачать PDF';
        button.setAttribute('aria-haspopup', 'dialog');
        button.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            const book = getBook();
            if (book.bookId) openBook(book, button).catch(console.error);
        });
        return button;
    }

    function injectButtons() {
        document.querySelectorAll('.app__book__actions').forEach(actions => {
            if (actions.querySelector(`:scope > .${BUTTON_CLASS}`)) return;
            if (!bookIdFor(actions)) return;
            const button = createButton('app__book__action', () => ({
                bookId: bookIdFor(actions),
                title: actions.closest('.app__book')?.querySelector('.app__book__title')?.textContent.trim()
            }));
            actions.insertBefore(button, actions.querySelector(':scope > [data-testid="book-offline"]') || actions.firstChild);
        });

        if (!readerBookId()) return;
        const toolbar = document.querySelector('.app__reader__topbar__actions');
        const bookmarks = toolbar?.querySelector(':scope > button[aria-label="Закладки"]');
        if (!bookmarks || toolbar.querySelector(`:scope > .${BUTTON_CLASS}`)) return;
        bookmarks.before(createButton('button-text button-text--touch', () => ({ bookId: readerBookId() })));
    }

    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        if (message?.action !== 'openAppDownloadDialog') return;
        const bookId = readerBookId();
        if (!bookId || message.bookId !== bookId) {
            sendResponse({ opened: false });
            return;
        }
        const trigger = document.querySelector(`.app__reader__topbar__actions > .${BUTTON_CLASS}`);
        openBook({ bookId }, trigger).then(
            opened => sendResponse({ opened }),
            () => sendResponse({ opened: false })
        );
        return true;
    });

    let scanScheduled = false;
    function scheduleScan() {
        if (scanScheduled) return;
        scanScheduled = true;
        requestAnimationFrame(() => {
            scanScheduled = false;
            injectButtons();
        });
    }

    new MutationObserver(scheduleScan).observe(document.documentElement, {
        childList: true,
        subtree: true
    });
    injectButtons();
})();
