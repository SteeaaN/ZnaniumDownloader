// Runs in the extension service worker so saved pages stay in the extension's storage.
(() => {
    const lifetime = 3 * 24 * 60 * 60 * 1000;
    const alarmName = 'classic-download-cleanup';
    let database;

    function openDatabase() {
        database ??= new Promise((resolve, reject) => {
            const request = indexedDB.open('znanium-classic-downloads', 1);
            request.onupgradeneeded = () => {
                const jobs = request.result.createObjectStore('jobs', {
                    keyPath: ['bookId', 'format', 'start', 'end']
                });
                jobs.createIndex('byBook', 'bookId');
                jobs.createIndex('byAttempt', 'lastAttempt');
                request.result.createObjectStore('pages', { keyPath: ['jobId', 'page'] });
            };
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        }).catch(error => {
            database = null;
            throw error;
        });
        return database;
    }

    async function transact(operation) {
        const db = await openDatabase();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(['jobs', 'pages'], 'readwrite');
            let result = null;
            tx.onabort = () => reject(tx.error);
            tx.oncomplete = () => resolve(result);
            operation(tx.objectStore('jobs'), tx.objectStore('pages'), value => { result = value; });
        });
    }

    function discard(jobs, pages, job) {
        jobs.delete([job.bookId, job.format, job.start, job.end]);
        pages.delete(IDBKeyRange.bound([job.id, job.start], [job.id, job.end]));
    }

    function pruneExpired() {
        return transact((jobs, pages) => {
            const cutoff = IDBKeyRange.upperBound(Date.now() - lifetime);
            const request = jobs.index('byAttempt').openCursor(cutoff);
            request.onsuccess = () => {
                const cursor = request.result;
                if (!cursor) return;
                discard(jobs, pages, cursor.value);
                cursor.continue();
            };
        });
    }

    function recentCheckpoint(bookId, message) {
        return transact((jobs, pages, reply) => {
            const request = jobs.index('byBook').getAll(bookId);
            request.onsuccess = () => {
                const cutoff = Date.now() - lifetime;
                let recent = null;
                for (const job of request.result) {
                    if (job.lastAttempt <= cutoff) {
                        discard(jobs, pages, job);
                    } else if (job.end <= message.totalPages && (job.format === 'pdf' || message.epub) &&
                        (!recent || job.lastAttempt > recent.lastAttempt)) {
                        recent = job;
                    }
                }
                reply(recent);
            };
        });
    }

    function checkpointRequest(bookId, message) {
        if (message.command === 'recent') return recentCheckpoint(bookId, message);
        const { format, start, end, page, jobId } = message;
        const validRange = (format === 'pdf' || format === 'epub') &&
            Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 1 && end >= start;
        if (!validRange) return null;

        return transact((jobs, pages, reply) => {
            const request = jobs.get([bookId, format, start, end]);
            request.onsuccess = () => {
                const now = Date.now();
                let job = request.result;
                if (job && job.lastAttempt <= now - lifetime) {
                    discard(jobs, pages, job);
                    job = null;
                }
                if (message.command === 'begin') {
                    job ??= { bookId, format, start, end, id: crypto.randomUUID(), saved: 0, lastSaved: start - 1 };
                    job.lastAttempt = now;
                    jobs.put(job);
                    reply(job);
                    return;
                }
                if (!job || job.id !== jobId) return;
                if (message.command === 'finish') {
                    discard(jobs, pages, job);
                    return;
                }
                if (!Number.isSafeInteger(page) || page < start || page > end) return;

                const pageKey = [job.id, page];
                const cached = message.command === 'write' ? pages.getKey(pageKey) : pages.get(pageKey);
                cached.onsuccess = () => {
                    if (message.command === 'read') {
                        reply(cached.result ?? null);
                        return;
                    }
                    if (message.command !== 'write' || typeof message.content !== 'string') return;
                    pages.put({ jobId: job.id, page, content: message.content, svgKey: message.svgKey });
                    if (!cached.result) job.saved++;
                    job.lastSaved = Math.max(job.lastSaved, page);
                    job.lastAttempt = now;
                    jobs.put(job);
                    reply(job);
                };
            };
        });
    }

    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
        if (message?.action !== 'classicCheckpoint') return;
        const address = sender.url || sender.tab?.url;
        if (!address || !sender.tab || sender.frameId > 0) return;
        const url = new URL(address);
        const bookId = url.searchParams.get('id');
        if (url.origin !== 'https://znanium.ru' || url.pathname !== '/read' || !/^\d+$/.test(bookId ?? '')) return;
        Promise.resolve(checkpointRequest(bookId, message)).then(
            data => sendResponse({ data }),
            error => {
                console.warn('Не удалось сохранить состояние старой загрузки.', error);
                sendResponse({ failed: true });
            }
        );
        return true;
    });

    if (chrome.alarms) {
        chrome.alarms.onAlarm.addListener(alarm => {
            if (alarm.name === alarmName) pruneExpired().catch(console.warn);
        });
        async function ensureCleanupAlarm() {
            try {
                if (!await chrome.alarms.get(alarmName)) await chrome.alarms.create(alarmName, { periodInMinutes: 60 });
            } catch (error) {
                console.warn(error);
            }
        }
        ensureCleanupAlarm();
    }
})();
