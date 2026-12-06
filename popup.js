const APP_ORIGIN = 'https://app.znanium.ru';
const RELEASE_API = 'https://api.github.com/repos/SteeaaN/ZnaniumDownloader/releases/latest';
const UPDATE_INTERVAL = 60 * 60 * 1000;

const main = document.querySelector('main');
const header = document.querySelector('header');
const instructions = document.getElementById('instructions');
const loginNote = document.getElementById('app-login');
const readerActions = document.getElementById('reader-actions');
const openDownload = document.getElementById('open-download');
const openApp = document.getElementById('open-app');
const readerStatus = document.getElementById('reader-status');
const themeSwitch = document.getElementById('theme-switch');
const updateIndicator = document.getElementById('update-indicator');
let storedTheme;
let inReader;

function setTheme(theme) {
    storedTheme = theme;
    const active = theme ?? (inReader === false && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    themeSwitch.checked = active === 'dark';
    document.documentElement.dataset.theme = active;
}

themeSwitch.addEventListener('change', () => {
    const theme = themeSwitch.checked ? 'dark' : 'light';
    setTheme(theme);
    chrome.storage.local.set({ theme }).catch(console.warn);
});

function isNewerVersion(tag, version) {
    const release = /^v?(\d+(?:\.\d+){0,3})$/i.exec(tag?.trim() || '');
    if (!release) return false;
    const latest = release[1].split('.').map(Number);
    const current = version.split('.').map(Number);
    for (let i = 0; i < Math.max(latest.length, current.length); i++) {
        const difference = (latest[i] ?? 0) - (current[i] ?? 0);
        if (difference) return difference > 0;
    }
    return false;
}

async function showUpdate(preferences) {
    const version = chrome.runtime.getManifest().version;
    if (preferences.manifestVersion === version) {
        updateIndicator.hidden = !preferences.hasUpdate;
        if (typeof preferences.hasUpdate === 'boolean' &&
            Date.now() - (preferences.lastUpdateCheck || 0) < UPDATE_INTERVAL) return;
    }
    const response = await fetch(RELEASE_API, { signal: AbortSignal.timeout?.(5000) });
    if (!response.ok) return;
    const release = await response.json();
    const hasUpdate = isNewerVersion(release.tag_name, version);
    updateIndicator.hidden = !hasUpdate;
    await chrome.storage.local.set({ manifestVersion: version, lastUpdateCheck: Date.now(), hasUpdate });
}

async function getSiteTab(active, popupTab) {
    if (!popupTab || active?.id !== popupTab.id) return active;

    // Some mobile browsers open the extension popup in a regular tab.
    if (typeof popupTab.openerTabId === 'number') {
        const opener = await chrome.tabs.get(popupTab.openerTabId).catch(() => null);
        if (opener) return opener;
    }
    const tabs = (await chrome.tabs.query({ windowId: popupTab.windowId }))
        .filter(tab => tab.id !== popupTab.id && !tab.url?.startsWith(chrome.runtime.getURL('')));
    if (tabs.length === 1) return tabs[0];
    return tabs.filter(tab => Number.isFinite(tab.lastAccessed))
        .sort((a, b) => b.lastAccessed - a.lastAccessed)[0];
}

async function showContext() {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    const extensionTab = await chrome.tabs.getCurrent?.();
    const popupTab = extensionTab ?? (active?.url?.startsWith(chrome.runtime.getURL('popup.html')) ? active : null);
    if (popupTab) enablePopupZoom();
    const tab = await getSiteTab(active, popupTab);
    const url = tab?.url ? new URL(tab.url) : null;
    const inApp = url?.origin === APP_ORIGIN;
    const onMainSite = url?.origin === 'https://znanium.ru';
    loginNote.hidden = inApp;
    openApp.hidden = !onMainSite;
    const bookId = inApp && url.pathname.match(/^\/reader\/(\d+)\/?$/)?.[1];
    const classicId = classicBookId(url);
    const openClassic = onlyWhenSelected => chrome.tabs.sendMessage(tab.id, {
        action: 'openClassicDownloadDialog', bookId: classicId, onlyWhenSelected
    });
    const classicMessage = result => result.waitingForCaptcha
        ? 'Вернитесь во вкладку читалки, чтобы ввести код проверки.'
        : 'Окно скачивания открыто во вкладке читалки.';
    inReader = Boolean(bookId);
    setTheme(storedTheme);

    if (classicId) {
        const result = await openClassic(true).catch(() => null);
        if (result?.opened) {
            header.hidden = instructions.hidden = openDownload.hidden = true;
            readerActions.hidden = readerStatus.hidden = false;
            readerStatus.textContent = classicMessage(result);
            if (!popupTab) window.close();
            return;
        }
    }

    if (inApp || onMainSite) {
        const proceed = classicId ? async () => {
            const result = await openClassic(false);
            if (!result?.opened) throw new Error('Старая читалка недоступна.');
            if (!popupTab) window.close();
            return classicMessage(result);
        } : null;
        addClassicDownloadLink(main, document.getElementById('primary'), proceed);
    }
    if (!bookId) return;

    header.hidden = true;
    instructions.hidden = true;
    readerActions.hidden = false;
    openDownload.addEventListener('click', async () => {
        openDownload.disabled = true;
        readerStatus.hidden = true;
        try {
            const result = await chrome.tabs.sendMessage(tab.id, { action: 'openAppDownloadDialog', bookId });
            if (!result?.opened) throw new Error('Читалка недоступна.');
            openDownload.hidden = true;
            readerStatus.textContent = 'Окно скачивания открыто на странице книги. Вернитесь во вкладку Знаниума.';
            readerStatus.hidden = false;
            if (!popupTab) window.close();
        } catch {
            readerStatus.textContent = 'Обновите вкладку читалки и попробуйте снова.';
            readerStatus.hidden = false;
            openDownload.disabled = false;
        }
    });
}

chrome.storage.local.get(['theme', 'manifestVersion', 'lastUpdateCheck', 'hasUpdate']).then(preferences => {
    setTheme(preferences.theme);
    return showUpdate(preferences);
}).catch(console.warn);
showContext().catch(console.warn).finally(() => { main.hidden = false; });
