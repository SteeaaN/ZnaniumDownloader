function classicBookId(url) {
    if (url?.origin !== 'https://znanium.ru' || url.pathname !== '/read') return null;
    const id = url.searchParams.get('id');
    return /^\d+$/.test(id ?? '') ? id : null;
}

function addClassicDownloadLink(parent, primary, proceed) {
    const link = document.createElement('button');
    link.type = 'button';
    link.className = 'classic-download-link';
    link.textContent = 'Нужен ePub или не работает скачивание';
    link.setAttribute('aria-expanded', 'false');

    const warning = document.createElement('section');
    warning.className = 'classic-download-warning';
    warning.hidden = true;
    warning.innerHTML = `
        <h2 id="classic-download-heading" tabindex="-1">Скачивание через старую читалку</h2>
        <ul>
            <li>Капча может появиться уже после нескольких страниц и повторяться дальше. Вводите код в самой читалке, чтобы продолжить с той же страницы.</li>
            <li>Страницы загружаются по одной, поэтому скачивание заметно медленнее.</li>
            <li>ePub доступен только у книг с текстовой версией. На отдельных страницах текста может не быть.</li>
            <li>Скачивание прервётся, если сайт отклонит запрос или вкладка читалки закроется.</li>
        </ul>
        <div class="classic-download-support">
            <h3>Если не работает основной способ</h3>
            <p>Сообщите о проблеме в <a href="https://github.com/SteeaaN/ZnaniumDownloader/issues" target="_blank" rel="noopener noreferrer">GitHub Issues</a>
            или напишите в <a href="https://chromewebstore.google.com/detail/nbeacgfllenjcnlliihklggcmamoenmn/support" target="_blank" rel="noopener noreferrer">поддержку</a>.</p>
        </div>
        <p class="classic-download-note" hidden>Откройте нужную книгу на znanium.ru и зайдите в её старую читалку. Затем снова откройте это меню.</p>
        <div class="classic-download-actions">
            <button type="button" class="classic-download-back">Назад</button>
            <button type="button" class="classic-download-proceed">Всё равно перейти</button>
        </div>
        <p class="classic-download-result" role="status" hidden></p>`;
    const heading = warning.querySelector('h2');
    const back = warning.querySelector('.classic-download-back');
    const next = warning.querySelector('.classic-download-proceed');
    const result = warning.querySelector('.classic-download-result');
    const note = warning.querySelector('.classic-download-note');
    const dialogLabel = parent.getAttribute('aria-labelledby');
    const scroller = parent instanceof HTMLDialogElement ? parent : document.scrollingElement;
    let previousScrollTop = 0;
    next.disabled = !proceed;
    note.hidden = Boolean(proceed);
    if (!proceed) {
        note.id = 'classic-download-note';
        next.setAttribute('aria-describedby', note.id);
    }

    function showWarning(show) {
        primary.hidden = link.hidden = show;
        warning.hidden = !show;
        link.setAttribute('aria-expanded', String(show));
        if (dialogLabel) parent.setAttribute('aria-labelledby', show ? 'classic-download-heading' : dialogLabel);
    }

    link.addEventListener('click', () => {
        previousScrollTop = scroller.scrollTop;
        result.hidden = true;
        showWarning(true);
        scroller.scrollTop = 0;
        heading.focus({ preventScroll: true });
    });
    back.addEventListener('click', () => {
        showWarning(false);
        scroller.scrollTop = previousScrollTop;
        link.focus({ preventScroll: true });
    });
    next.addEventListener('click', async () => {
        if (!proceed) return;
        next.disabled = true;
        result.hidden = true;
        try {
            const message = await proceed();
            if (message) {
                result.textContent = message;
                result.hidden = false;
            }
        } catch (error) {
            console.error(error);
            result.textContent = 'Окно скачивания не открылось. Обновите вкладку читалки и попробуйте ещё раз.';
            result.hidden = false;
        } finally {
            next.disabled = false;
        }
    });
    parent.append(link, warning);
    return () => {
        showWarning(false);
        scroller.scrollTop = 0;
    };
}
