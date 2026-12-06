const ZNANIUM_APP_HOME = 'https://app.znanium.ru/';
let znaniumAppGuide;

function addZnaniumAppLauncher() {
    const nativeOffline = document.getElementById('controls-load-offline');
    if (!nativeOffline || document.getElementById('znanium-app-reader-link')) return;

    const dialog = document.createElement('dialog');
    znaniumAppGuide = dialog;
    dialog.id = 'znanium-app-guide';
    dialog.setAttribute('aria-labelledby', 'znanium-app-guide-title');
    dialog.innerHTML = `
        <div class="znanium-app-guide-content">
        <h2 id="znanium-app-guide-title" tabindex="-1" autofocus>Скачивание и чтение офлайн</h2>
        <ol>
            <li>
                Откройте <a href="${ZNANIUM_APP_HOME}">веб-приложение Знаниума</a> во вкладке браузера с расширением. Устанавливать приложение не нужно.
                Войдите в свой аккаунт, если ещё не входили там.
            </li>
            <li>Найдите нужную книгу на главной в разделе «Продолжить чтение» или во вкладке «История».</li>
            <li>Нажмите «Скачать PDF» рядом с книгой.</li>
        </ol>
        <div class="znanium-app-guide-actions">
            <form method="dialog"><button type="submit">Назад</button></form>
            <a href="${ZNANIUM_APP_HOME}">Открыть app.znanium.ru</a>
        </div></div>`;
    const resetWarning = addClassicDownloadLink(dialog, dialog.querySelector('.znanium-app-guide-content'), async () => {
        dialog.close();
        await openClassicDownload(button);
    });

    function isBackdrop(event) {
        if (event.target !== dialog) return false;
        const bounds = dialog.getBoundingClientRect();
        return event.clientX < bounds.left || event.clientX >= bounds.right ||
            event.clientY < bounds.top || event.clientY >= bounds.bottom;
    }

    let pressedOnBackdrop = false;
    dialog.addEventListener('pointerdown', event => {
        event.stopPropagation();
        pressedOnBackdrop = isBackdrop(event);
    });
    dialog.addEventListener('click', event => {
        event.stopPropagation();
        if (event.target.closest('.znanium-app-guide-content a') || (pressedOnBackdrop && isBackdrop(event))) dialog.close();
        pressedOnBackdrop = false;
    });
    for (const type of ['pointerup', 'pointermove', 'mousedown', 'mouseup', 'dblclick', 'contextmenu']) {
        dialog.addEventListener(type, event => event.stopPropagation());
    }
    document.body.append(dialog);

    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'znanium-app-reader-link';
    button.title = 'Скачать PDF через веб-приложение Знаниума';
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-haspopup', 'dialog');
    const icon = document.createElement('span');
    icon.textContent = 'PDF';
    icon.setAttribute('aria-hidden', 'true');
    button.append(icon);
    button.addEventListener('click', () => {
        if (ZnaniumDownloadDialog.classicSelected) {
            Promise.resolve(openClassicDownload(button)).catch(console.error);
            return;
        }
        resetWarning();
        dialog.showModal();
    });

    function matchNativeControl() {
        const bounds = nativeOffline.getBoundingClientRect();
        const iconBounds = nativeOffline.querySelector('svg')?.getBoundingClientRect();
        const gutter = iconBounds ? Math.max(0, iconBounds.left - bounds.left) : 0;

        if (bounds.width > 0) button.style.width = `${bounds.width}px`;
        if (bounds.height > 0) button.style.height = `${bounds.height}px`;
        button.style.setProperty('--znanium-control-offset', `${gutter / 2}px`);
    }
    matchNativeControl();
    nativeOffline.before(button);
    new ResizeObserver(matchNativeControl).observe(nativeOffline);
}

if (classicBookId(new URL(location.href))) {
    function stopReaderInput(event) {
        if (znaniumAppGuide?.open || ZnaniumDownloadDialog.isOpen) event.stopImmediatePropagation();
    }

    // Keep reader shortcuts and drag handlers away from the dialog's native input controls.
    for (const type of [
        'keydown', 'keypress', 'keyup', 'mousedown', 'mousemove', 'mouseup',
        'wheel', 'touchstart', 'touchmove', 'touchend', 'selectstart', 'copy'
    ]) {
        window.addEventListener(type, stopReaderInput, { capture: true, passive: true });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', addZnaniumAppLauncher, { once: true });
        window.addEventListener('load', addZnaniumAppLauncher, { once: true });
    } else {
        addZnaniumAppLauncher();
    }
}
