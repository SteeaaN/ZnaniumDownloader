importScripts('legacy-checkpoints.js');

function reportActionError(error) {
    if (!error?.message?.startsWith('No tab with id:')) console.warn(error);
}

chrome.runtime.onInstalled.addListener(() => {
    chrome.action.enable().catch(reportActionError);
    // Reset per-tab overrides set by older versions of the extension.
    chrome.tabs.query({}).then(tabs => {
        for (const { id } of tabs) {
            if (typeof id !== 'number') continue;
            chrome.action.setPopup({ tabId: id, popup: 'popup.html' }).catch(reportActionError);
            chrome.action.enable(id).catch(reportActionError);
        }
    }).catch(reportActionError);
});
