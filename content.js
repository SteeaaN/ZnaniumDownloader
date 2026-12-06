async function createWorker() {
    const workerUrl = chrome.runtime.getURL("worker.js");
    const response = await fetch(workerUrl);
    let code = await response.text();

    const libs = [
        "libs/pdfkit.standalone.js",
        "libs/blob-stream.min.js",
        "libs/SVG-to-PDFKit.js",
        "libs/jszip.min.js"
    ].map(l => chrome.runtime.getURL(l));

    const header = `importScripts(${libs.map(u => `"${u}"`).join(", ")});\n`;
    const blob = new Blob([header + code], { type: "application/javascript" });
    return new Worker(URL.createObjectURL(blob));
}

function getDecryptionKey() {
    const renderVerInput = document.querySelector('#render-ver');
    return renderVerInput.value.split(':')[0];
}

async function getBookMetadata(bookId) {
    const response = await fetch(`https://znanium.ru/catalog/document?id=${bookId}`, {
        headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Safari/537.36'
        }
    });
    if (!response.ok) {
        console.error('Ошибка загрузки страницы');
        return { author: 'Неизвестный автор', toc: null };
    }
    const html = await response.text();
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    let author = 'Неизвестный автор';
    const authorDiv = doc.querySelector('.book-link.qa_booklist_autors');
    if (authorDiv) {
        const firstAuthor = authorDiv.querySelector('a');
        if (firstAuthor) {
            author = firstAuthor.textContent.trim();
        }
    }
    let toc = null;
    const tocContainer = doc.querySelector('.book-single__headers-wrap');
    if (tocContainer) {
        toc = parseTableOfContents(tocContainer);
    }
    return { author, toc };
}

function parseTableOfContents(container) {
    function parseItems(parentElement) {
        let items = [];
        parentElement.querySelectorAll(":scope > .book-single__header-item").forEach((item) => {
            const titleElement = item.querySelector(".title");
            const pageElement = item.querySelector(".page-number");
            const subItemsContainer = item.querySelector(".subitems");
            if (titleElement && pageElement) {
                let tocItem = {
                    title: titleElement.textContent.trim(),
                    page: parseInt(pageElement.textContent.trim(), 10),
                    link: titleElement.getAttribute("href"),
                    subitems: subItemsContainer ? parseItems(subItemsContainer) : []
                };
                items.push(tocItem);
            }
        });
        return items;
    }

    return parseItems(container);
}

class ReaderAccessError extends Error {}

async function requestPage(pageNumber, bookId, format) {
    return new Promise((resolve, reject) => {
        function messageHandler(event) {
            if (event.source !== window || !event.data) return;
            if (event.data.action === "pageCaptchaState" && event.data.pageNumber === pageNumber) {
                chrome.runtime.sendMessage({ action: "captchaState", pageNumber: event.data.waiting ? pageNumber : null });
            } else if (event.data.action === "pageResponse") {
                window.removeEventListener("message", messageHandler);
                resolve(event.data.page);
            } else if (event.data.action === "pageAccessDenied" && event.data.pageNumber === pageNumber) {
                window.removeEventListener("message", messageHandler);
                reject(new ReaderAccessError(event.data.message));
            } else if (event.data.action === "pageError") {
                window.removeEventListener("message", messageHandler);
                reject(new Error(event.data.error));
            }
        }
        window.addEventListener("message", messageHandler);
        window.postMessage({
            action: "getPage",
            pageNumber: pageNumber,
            bookId: bookId,
            format: format
        }, "*");
    });
}

async function fetchPage(bookId, pageNumber, format) {
    let attempts = 0;
    const maxAttempts = 25;
    while (attempts < maxAttempts) {
        try {
            let pageContent = await requestPage(pageNumber, bookId, format);
            let parser = new DOMParser();
            let xmlDoc = parser.parseFromString(pageContent, "text/xml");
            if (format === 'epub') {
                let pageTextElement = xmlDoc.querySelector("page_text");
                if (!pageTextElement?.textContent?.trim()) {
                    throw new Error("Текст страницы не найден");
                }
                return pageTextElement.textContent.trim();
            } else {
                let bookpageElement = xmlDoc.querySelector("bookpage");
                if (!bookpageElement?.textContent?.trim()) {
                    throw new Error("SVG не найден");
                }
                return bookpageElement.textContent.trim();
            }
        } catch (error) {
            if (error instanceof ReaderAccessError) throw error;
            console.log(`Ошибка при загрузке страницы ${pageNumber}, попытка ${attempts + 1}/${maxAttempts}:`, error);
            attempts++;
            if (attempts >= maxAttempts) {
                alert(`Не удалось загрузить страницу ${pageNumber} после ${maxAttempts} попыток`);
                setError(`Не удалось загрузить страницу ${pageNumber} после ${maxAttempts} попыток`);
                return;
            }
            await new Promise(resolve => setTimeout(resolve, 2500));
        }
    }
}

async function downloadEPUB(startPage, endPage, bookTitle, bookId, totalPages, worker, processedPages) {
    const { author, toc } = await getBookMetadata(bookId);

    worker.postMessage({
        action: "initEPUB",
        bookTitle,
        bookId,
        author,
        toc
    });

    let downloadStopped = false;
    let allPagesQueued = false;
    let finalizeRequested = false;
    let pagesQueuedCount = 0;

    const tryFinalizeEPUB = () => {
        if (!finalizeRequested && allPagesQueued && !downloadStopped && processedPages === pagesQueuedCount) {
            if (pagesQueuedCount === 0) {
                chrome.runtime.sendMessage({ action: "stopDownload" });
                worker.terminate();
                return;
            }
            finalizeRequested = true;
            worker.postMessage({ action: "finalizeEPUB" });
        }
    };

    worker.onmessage = (e) => {
        if (e.data.action === "pageAdded") {
            processedPages++;
            updateProgress(Math.round((processedPages / totalPages) * 100));
            tryFinalizeEPUB();
        } else if (e.data.action === "done") {
            const blob = e.data.blob;
            const link = document.createElement("a");
            link.href = URL.createObjectURL(blob);
            link.download = `${bookTitle}.epub`;
            link.click();
            chrome.runtime.sendMessage({ action: "stopDownload" });
            finalizeRequested = true;
            worker.terminate();
        } else if (e.data.action === "error") {
            console.error("Worker error EPUB:", e.data.error);
            setError(`Ошибка в воркере EPUB: ${e.data.error || 'неизвестная ошибка'}`);
            chrome.runtime.sendMessage({ action: "stopDownload" });
            downloadStopped = true;
            finalizeRequested = true;
            worker.terminate();
        }
    };

    for (let page = startPage; page <= endPage; page++) {
        if (downloadStopped) break;
        let pageContent = await fetchPage(bookId, page, "epub");
        if (pageContent === undefined) {
            setError(`Скачивание прервано на странице ${page}`);
            break;
        }
        worker.postMessage({ action: "addPageEPUB", text: pageContent });
        pagesQueuedCount++;
    }

    allPagesQueued = true;
    tryFinalizeEPUB();
}

async function downloadPDF(startPage, endPage, bookTitle, bookId, totalPages, worker, processedPages) {
    const decryptionKey = getDecryptionKey();
    worker.postMessage({ action: "initPDF", bookTitle });

    let downloadStopped = false;
    let allPagesQueued = false;
    let finalizeRequested = false;
    let pagesQueuedCount = 0;

    const tryFinalizePDF = () => {
        if (!finalizeRequested && allPagesQueued && !downloadStopped && processedPages === pagesQueuedCount) {
            if (pagesQueuedCount === 0) {
                chrome.runtime.sendMessage({ action: "stopDownload" });
                worker.terminate();
                return;
            }
            finalizeRequested = true;
            worker.postMessage({ action: "finalizePDF" });
        }
    };

    worker.onmessage = (e) => {
        if (e.data.action === "pageAdded") {
            processedPages++;
            updateProgress(Math.round((processedPages / totalPages) * 100));
            tryFinalizePDF();
        } else if (e.data.action === "done") {
            finalizeRequested = true;
            const dataBuffer = e.data.buffer;
            const blob = dataBuffer ? new Blob([dataBuffer], { type: 'application/pdf' }) : e.data.blob;
            const link = document.createElement("a");
            link.href = URL.createObjectURL(blob);
            link.download = `${bookTitle}.pdf`;
            link.click();
            chrome.runtime.sendMessage({ action: "stopDownload" });
            worker.terminate();
        } else if (e.data.action === "error") {
            console.error("Worker error PDF:", e.data.error);
            setError(`Ошибка при скачивании страницы: ${e.data.error || 'неизвестная ошибка'}`);
            chrome.runtime.sendMessage({ action: "stopDownload" });
            downloadStopped = true;
            finalizeRequested = true;
            worker.terminate();
        }
    };

    for (let page = startPage; page <= endPage; page++) {
        if (downloadStopped) break;
        let pageContent = await fetchPage(bookId, page, "pdf");
        if (pageContent === undefined) {
            setError(`Скачивание прервано на странице ${page}`);
            break;
        }
        worker.postMessage({
            action: "addPagePDF",
            svgData: pageContent,
            key: decryptionKey,
            pageNumber: page
        });
        pagesQueuedCount++;
    }
    allPagesQueued = true;
    tryFinalizePDF();
}

async function startDownload(startPage, endPage, format) {
    const bookTitle = document.querySelector('p.book__name a')?.textContent.trim() || "Книга";
    const bookId = getBookIdFromURL();
    let worker;
    try {
        if (!bookId) throw new Error('Номер книги не найден в ссылке.');
        if (format !== "epub" && !document.querySelector('#render-ver')) {
            throw new Error('Не найден ключ расшифровки.');
        }

        const totalPages = endPage - startPage + 1;
        worker = await createWorker();
        if (format === "epub") {
            await downloadEPUB(startPage, endPage, bookTitle, bookId, totalPages, worker, 0);
        } else {
            await downloadPDF(startPage, endPage, bookTitle, bookId, totalPages, worker, 0);
        }
    } catch (error) {
        if (worker) {
            worker.onmessage = null;
            worker.terminate();
        }
        chrome.runtime.sendMessage({ action: "stopDownload", error: error.message });
    }
}

function updateProgress(percentage) {
    chrome.runtime.sendMessage({ action: 'updateProgress', percentage });
}

function getBookIdFromURL() {
    return new URLSearchParams(window.location.search).get('id');
}

function setError(text) {
    chrome.runtime.sendMessage({ action: 'setError', text });
}

window.startDownload = startDownload;
