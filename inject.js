(function () {
    console.log('injected');

    function isCaptchaResponse(response) {
        return Number.parseInt(response?.querySelector("status")?.textContent, 10) === 4;
    }

    function openReaderCaptcha({ bookId, pageNumber }, onVerified, onCancelled) {
        const dialog = typeof readercaptchadlg === "undefined"
            ? window.readerCaptchaDlg
            : readercaptchadlg;
        const dialogSelector = "#modal-reader-captcha2";
        const modal = document.querySelector(dialogSelector);
        if (typeof dialog?.showDlg !== "function" || !modal) return false;

        let focusedInput;
        function focusCodeInput() {
            const input = modal.querySelector("input#captcha-get-code");
            if (!input || input === focusedInput || input.disabled ||
                !input.getClientRects().length || getComputedStyle(input).visibility !== "visible") return;
            input.focus({ preventScroll: true });
            if (document.activeElement === input) focusedInput = input;
        }

        const focusObserver = new MutationObserver(focusCodeInput);
        let settled = false;
        try {
            focusObserver.observe(modal, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ["class", "style", "hidden", "disabled", "open"]
            });
            dialog.showDlg({
                dialogSelector,
                documentID: bookId,
                pageNum: pageNumber,
                readerHost: document.querySelector("#reader-host")?.value ?? "",
                onSuccess() {
                    focusObserver.disconnect();
                    if (settled) return;
                    settled = true;
                    onVerified();
                },
                onClose() {
                    focusObserver.disconnect();
                    // При верном коде читалка закрывает окно и затем вызывает onSuccess в том же вызове.
                    queueMicrotask(() => {
                        if (settled) return;
                        settled = true;
                        onCancelled();
                    });
                }
            });
            focusCodeInput();
            return true;
        } catch (error) {
            focusObserver.disconnect();
            console.warn("[ZnaniumDownloader] Не удалось открыть окно капчи", error);
            return false;
        }
    }

    function reportAccessDenied(pageNumber, message) {
        window.postMessage({ action: "pageAccessDenied", pageNumber, message }, "*");
    }

    function requestPage(data, verified = false) {
        const { pageNumber, bookId, format } = data;

        function handleCaptcha() {
            if (verified) {
                reportAccessDenied(pageNumber, `Знаниум снова запросил проверку для страницы ${pageNumber}. Загрузка остановлена.`);
                return;
            }
            const opened = openReaderCaptcha(data, () => {
                window.postMessage({ action: "pageCaptchaState", pageNumber, waiting: false }, "*");
                try {
                    requestPage(data, true);
                } catch (error) {
                    console.warn("[ZnaniumDownloader] Не удалось продолжить загрузку", error);
                    reportAccessDenied(pageNumber, `Не удалось продолжить загрузку со страницы ${pageNumber}.`);
                }
            }, () => {
                reportAccessDenied(pageNumber, `Загрузка отменена на странице ${pageNumber}. Окно проверки закрыто.`);
            });
            if (opened) {
                window.postMessage({ action: "pageCaptchaState", pageNumber, waiting: true }, "*");
            } else {
                reportAccessDenied(pageNumber, `Загрузка остановлена на странице ${pageNumber}. Откройте её в читалке, чтобы пройти проверку.`);
            }
        }

        const isEpub = format === "epub";
        // Match the reader's normal page requests (cacheOnly = false).
        const jwt = window.readercontrols.reader.reader.makeAuthorizationKey(pageNumber, false);
        const url = isEpub
            ? `https://znanium.ru/read/page?doc=${bookId}&page=${pageNumber}&current=1&text=1&q=`
            : `https://znanium.ru/read/page?doc=${bookId}&page=${pageNumber}&current=1&d=&t=svg`;

        $.ajax({
            method: "GET",
            dataType: "xml",
            url: url,
            async: true,
            crossDomain: true,
            xhrFields: { withCredentials: true },
            headers: isEpub ? {} : { Accept: "*/*" },
            beforeSend: function (e) {
                e.setRequestHeader("Authorization", "Bearer " + jwt);
            },
            success(response) {
                if (isCaptchaResponse(response)) {
                    handleCaptcha();
                    return;
                }
                const xmlString = new XMLSerializer().serializeToString(response);
                window.postMessage({ action: "pageResponse", page: xmlString }, "*");
            },
            error(jqXHR, textStatus, errorThrown) {
                const status = jqXHR.status;
                if (status !== 429 && isCaptchaResponse(jqXHR.responseXML)) {
                    handleCaptcha();
                    return;
                }
                if (status === 403 || status === 429) {
                    reportAccessDenied(pageNumber, `Знаниум отклонил запрос страницы ${pageNumber} (HTTP ${status}). Загрузка остановлена.`);
                    return;
                }
                window.postMessage({ action: "pageError", error: `Ошибка загрузки страницы ${pageNumber}: ${textStatus} - ${errorThrown}` }, "*");
            }
        });
    }

    window.addEventListener("message", (event) => {
        if (event.source !== window || event.data?.action !== "getPage") return;
        try {
            requestPage(event.data);
        } catch (error) {
            window.postMessage({ action: "pageError", error: error.message }, "*");
        }
    });
})();