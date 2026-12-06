const DOWNLOAD_PENDING_TIMEOUT = 2000;
let currentDownload = null;
let pendingDownloadTimer = null;
const downloadStorage = chrome.storage.session;
const downloadStateReady = downloadStorage?.get("activeDownload").then(({ activeDownload }) => {
    currentDownload = activeDownload ?? null;
}).catch(error => console.error("[ZnaniumDownloader] Не удалось восстановить загрузку", error));

function saveDownloadState() {
    const operation = currentDownload
        ? downloadStorage?.set({ activeDownload: currentDownload })
        : downloadStorage?.remove("activeDownload");
    return operation?.catch(error => console.error("[ZnaniumDownloader] Не удалось сохранить состояние загрузки", error));
}

function resetDownloadState(lockTabId) {
    if (!currentDownload) return;

    if (typeof lockTabId === "number" && typeof currentDownload.tabId === "number" && currentDownload.tabId !== lockTabId) {
        return;
    }

    const targetTabId = typeof currentDownload.tabId === "number" ? currentDownload.tabId : lockTabId;

    if (typeof targetTabId === "number") {
        chrome.action.setBadgeText({ tabId: targetTabId, text: "" }).catch(() => {});
    }

    if (pendingDownloadTimer) {
        clearTimeout(pendingDownloadTimer);
        pendingDownloadTimer = null;
    }

    currentDownload = null;
    return saveDownloadState();
}

async function requestWakeLock() {
    try {
        chrome.power.requestKeepAwake("system");
        chrome.power.requestKeepAwake("display");
    } catch (err) {
        console.log("[Chrome Power] Ошибка:", err);
    }
}

async function releaseWakeLock() {
    try {
        chrome.power.releaseKeepAwake();
    } catch (err) {
        console.log("[Chrome Power] Ошибка:", err);
    }
}

async function handleDownloadMessage(request, sender) {
    await downloadStateReady;
    const tabId = sender.tab?.id;
    const ownsDownload = typeof tabId === "number" && currentDownload?.tabId === tabId;

    if (request.action === "captchaState") {
        if (!ownsDownload || currentDownload.status !== "active") return;
        currentDownload.captchaPage = request.pageNumber;
        chrome.action.setBadgeText({
            tabId,
            text: request.pageNumber === null ? `${currentDownload.lastProgress}%` : "CAP"
        }).catch(() => {});
        return saveDownloadState();
    }

    if (request.action === "updateProgress") {
        if (!ownsDownload || request.percentage === currentDownload.lastProgress) return;
        currentDownload.lastProgress = request.percentage;
        if (currentDownload.captchaPage != null) return saveDownloadState();
        return chrome.action.setBadgeText({
            tabId,
            text: request.percentage < 100 ? `${request.percentage}%` : ""
        });
    }

    if (request.action === "attemptStartDownload") {
        if (currentDownload && (currentDownload.status === "pending" || currentDownload.status === "active")) {
            return { success: false, reason: "download_in_progress" };
        }

        currentDownload = {
            tabId: request.tabId ?? null,
            startPage: request.startPage,
            endPage: request.endPage,
            format: request.format,
            status: "pending",
            lastProgress: 0
        };

        if (pendingDownloadTimer) {
            clearTimeout(pendingDownloadTimer);
        }
        pendingDownloadTimer = setTimeout(() => {
            if (currentDownload && currentDownload.status === "pending") {
                resetDownloadState();
            }
        }, DOWNLOAD_PENDING_TIMEOUT);
        return { success: true };
    }

    if (request.action === "getCurrentDownloadState") {
        const download = currentDownload;
        if (!download) return { isDownloading: false };
        const badgeText = typeof download.tabId === "number"
            ? await chrome.action.getBadgeText({ tabId: download.tabId }).catch(() => "")
            : "";
        if (download !== currentDownload) return { isDownloading: false };
        return {
            isDownloading: true,
            startPage: download.startPage,
            endPage: download.endPage,
            format: download.format,
            tabId: download.tabId,
            badgeText,
            lastProgress: download.lastProgress,
            captchaPage: download.captchaPage ?? null
        };
    }

    if (request.action === "startDownload") {
        if (typeof tabId !== "number" || (currentDownload && !ownsDownload)) return;
        if (!currentDownload) {
            currentDownload = {};
        }

        currentDownload.startPage = request.startPage ?? currentDownload.startPage;
        currentDownload.endPage = request.endPage ?? currentDownload.endPage;
        currentDownload.format = request.format ?? currentDownload.format;
        currentDownload.tabId = tabId;
        currentDownload.status = "active";
        currentDownload.lastProgress = currentDownload.lastProgress ?? 0;

        if (pendingDownloadTimer) {
            clearTimeout(pendingDownloadTimer);
            pendingDownloadTimer = null;
        }

        requestWakeLock();
        return saveDownloadState();
    }

    if (request.action === "stopDownload" && ownsDownload) {
        releaseWakeLock();
        return resetDownloadState(tabId);
    }
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    handleDownloadMessage(request, sender).then(sendResponse, error => {
        console.error("[ZnaniumDownloader] Ошибка состояния загрузки", error);
        sendResponse();
    });
    return true;
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.action.disable();
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status === 'loading') await downloadStateReady;
  if (changeInfo.status === 'loading' && currentDownload && currentDownload.tabId === tabId) {
    releaseWakeLock();
    resetDownloadState(tabId);
  }

  if (!tab.url) return;

  const url = new URL(tab.url);
  const isZnaniumReader =
    url.hostname === 'znanium.ru' &&
    url.pathname === '/read' &&
    url.searchParams.has('id');

  if (isZnaniumReader) {
    chrome.action.enable(tabId);
    chrome.action.setPopup({ tabId, popup: 'popup.html' });
  } else {
    chrome.action.disable(tabId);
    chrome.action.setPopup({ tabId, popup: '' });
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  await downloadStateReady;
  if (currentDownload && currentDownload.tabId === tabId) {
    releaseWakeLock();
    resetDownloadState(tabId);
  }
});
