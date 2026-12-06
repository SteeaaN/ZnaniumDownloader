async function createZnaniumDownloadWorker(legacy = false) {
    const response = await fetch(chrome.runtime.getURL('worker.js'));
    if (!response.ok) throw new Error('Не удалось запустить обработку книги.');
    const libs = [
        'libs/pdfkit.standalone.js',
        'libs/blob-stream.min.js',
        'libs/SVG-to-PDFKit.js',
        'libs/jszip.min.js'
    ];
    if (legacy) libs.push('legacy-worker.js');
    const urls = libs.map(path => JSON.stringify(chrome.runtime.getURL(path)));
    const code = await response.text();
    const url = URL.createObjectURL(new Blob([`importScripts(${urls.join(',')});\n`, code], {
        type: 'application/javascript'
    }));
    try {
        return new Worker(url);
    } finally {
        URL.revokeObjectURL(url);
    }
}

function sendZnaniumWorkerMessage(worker, message, onProgress) {
    return new Promise((resolve, reject) => {
        worker.onmessage = ({ data }) => {
            if (data.action === 'error') {
                reject(new Error(data.error));
            } else if (data.action === 'progress') {
                onProgress?.(data);
            } else {
                resolve(data);
            }
        };
        worker.onerror = event => reject(new Error(event.message || 'Ошибка обработки книги.'));
        worker.onmessageerror = () => reject(new Error('Не удалось прочитать результат обработки книги.'));
        worker.postMessage(message, message.buffer ? [message.buffer] : []);
    });
}

function formatZnaniumBookTitle(title, author) {
    const normalize = value => value.replace(/[\s.]+/g, '').toLowerCase();
    return author && !normalize(title).startsWith(normalize(author))
        ? `${author} — ${title}` : title;
}

function saveZnaniumBook({ blob, buffer }, title, format = 'pdf') {
    const filename = String(title || 'Книга').replace(/[\\/:*?"<>|\r\n]+/g, ' ')
        .replace(/\s+/g, ' ').trim().slice(0, 180) || 'Книга';
    const file = blob ?? new Blob([buffer], { type: format === 'epub' ? 'application/epub+zip' : 'application/pdf' });
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${filename}.${format}`;
    link.hidden = true;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
}
