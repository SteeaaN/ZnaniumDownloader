(() => {
    if (location.origin !== 'https://znanium.ru' || location.pathname !== '/read') return;
    const bookId = new URLSearchParams(location.search).get('id');
    if (!/^\d+$/.test(bookId ?? '')) return;

    function openCaptcha(page, verified, cancelled) {
        const dialog = typeof readercaptchadlg === 'undefined' ? window.readerCaptchaDlg : readercaptchadlg;
        const selector = '#modal-reader-captcha2';
        const modal = document.querySelector(selector);
        if (typeof dialog?.showDlg !== 'function' || !modal) return false;

        function focusCode() {
            const input = modal.querySelector('#captcha-get-code');
            if (input?.getClientRects().length && !input.disabled && document.activeElement !== input) {
                input.focus({ preventScroll: true });
            }
        }

        let settled = false;
        const observer = new MutationObserver(focusCode);
        observer.observe(modal, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['class', 'style', 'hidden', 'disabled', 'open']
        });
        try {
            dialog.showDlg({
                dialogSelector: selector,
                documentID: bookId,
                pageNum: page,
                readerHost: document.querySelector('#reader-host')?.value ?? '',
                onSuccess() {
                    observer.disconnect();
                    if (settled) return;
                    settled = true;
                    verified();
                },
                onClose() {
                    observer.disconnect();
                    // The reader can close the dialog and call onSuccess in the same turn.
                    queueMicrotask(() => {
                        if (settled) return;
                        settled = true;
                        cancelled();
                    });
                }
            });
        } catch (error) {
            observer.disconnect();
            throw error;
        }
        focusCode();
        return true;
    }

    function requestPage({ page, format }, report) {
        function send(verified = false) {
            const params = new URLSearchParams({ doc: bookId, page, current: 1 });
            if (format === 'epub') {
                params.set('text', '1');
                params.set('q', '');
            } else {
                params.set('d', '');
                params.set('t', 'svg');
            }

            function handleCaptcha() {
                if (verified) {
                    report('error', { message: 'Знаниум снова запросил проверку для той же страницы.' });
                    return;
                }
                try {
                    const opened = openCaptcha(page, () => {
                        report('captcha', { waiting: false });
                        try {
                            send(true);
                        } catch (error) {
                            report('error', { message: error.message });
                        }
                    }, () => report('error', { message: 'Окно проверки закрыто. Скачивание остановлено.' }));
                    if (opened) report('captcha', { waiting: true });
                    else report('error', { message: 'Откройте запрошенную страницу в читалке и пройдите проверку.' });
                } catch (error) {
                    report('error', { message: error.message });
                }
            }

            const authorization = window.readercontrols.reader.reader.makeAuthorizationKey(page, false);
            window.$.ajax({
                method: 'GET',
                url: `${location.origin}/read/page?${params}`,
                dataType: 'xml',
                crossDomain: true,
                xhrFields: { withCredentials: true },
                timeout: 20000,
                headers: format === 'pdf'
                    ? { Authorization: `Bearer ${authorization}`, Accept: '*/*' }
                    : { Authorization: `Bearer ${authorization}` },
                success(xml) {
                    if (xml.querySelector('status')?.textContent.trim() === '4') {
                        handleCaptcha();
                    } else {
                        report('page', { xml: new XMLSerializer().serializeToString(xml) });
                    }
                },
                error(xhr, status) {
                    if (xhr.status !== 429 && xhr.responseXML?.querySelector('status')?.textContent.trim() === '4') {
                        handleCaptcha();
                        return;
                    }
                    const retryable = !verified && (status === 'timeout' || xhr.status >= 500);
                    report('error', { message: `Читалка отклонила запрос страницы ${page}.`, retryable });
                }
            });
        }

        send();
    }

    window.addEventListener('message', event => {
        const data = event.data;
        if (event.source !== window || event.origin !== location.origin ||
            data?.action !== 'getClassicBookPage' || data.bookId !== bookId ||
            !Number.isSafeInteger(data.page) || data.page < 1 ||
            (data.format !== 'pdf' && data.format !== 'epub') || typeof data.requestId !== 'string') return;
        const report = (type, payload) => window.postMessage({
            action: 'classicBookPageResult',
            requestId: data.requestId,
            type,
            ...payload
        }, location.origin);
        try {
            requestPage(data, report);
        } catch (error) {
            report('error', { message: error.message });
        }
    });
})();
