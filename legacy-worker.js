let epub;

function escapeEpubText(text) {
    return text.replace(/[<>&"']/g, char => ({
        '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;'
    })[char]);
}

function epubXhtml(title, body) {
    return `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="ru" xml:lang="ru">
<head><title>${title}</title></head><body>${body}</body>
</html>`;
}

function startEpub({ bookTitle, author, bookId, toc = [] }) {
    const zip = new JSZip();
    zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
    epub = { zip, title: escapeEpubText(bookTitle), author: escapeEpubText(author || ''),
        bookId: escapeEpubText(bookId), toc, pages: [] };
}

function addEpubPage({ page, text }) {
    const body = escapeEpubText(text.replace(/^<pre[^>]*>|<\/pre>$/gi, ''))
        .split(/\r?\n+/).map(line => `<p>${line.trim()}</p>`).join('\n');
    epub.zip.file(`EPUB/page${page}.xhtml`, epubXhtml(`${epub.title} — ${page}`, body));
    epub.pages.push(page);
}

async function finalizeEpub() {
    const { zip, title, author, bookId, toc, pages } = epub;
    const included = new Set(pages);
    function tocItems(items) {
        return items.map(({ title, page, subitems = [] }) => {
            const children = tocItems(subitems);
            if (!included.has(page)) return children;
            const nested = children ? `<ol>${children}</ol>` : '';
            return `<li><a href="page${page}.xhtml">${escapeEpubText(title)}</a>${nested}</li>`;
        }).join('');
    }
    const links = tocItems(toc) || pages.map(page => `<li><a href="page${page}.xhtml">Страница ${page}</a></li>`).join('');
    zip.file('EPUB/nav.xhtml', epubXhtml('Оглавление', `<nav epub:type="toc"><h1>Оглавление</h1><ol>${links}</ol></nav>`));
    zip.file('EPUB/content.opf', `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="bookid" version="3.0">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:title>${title}</dc:title><dc:identifier id="bookid">${bookId}</dc:identifier><dc:language>ru</dc:language>
${author ? `<dc:creator>${author}</dc:creator>` : ''}
<meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</meta>
</metadata>
<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
${pages.map(page => `<item id="p${page}" href="page${page}.xhtml" media-type="application/xhtml+xml"/>`).join('\n')}
</manifest><spine>${pages.map(page => `<itemref idref="p${page}"/>`).join('')}</spine>
</package>`);
    zip.file('META-INF/container.xml', `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="EPUB/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`);

    const buffer = await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
    self.postMessage({ action: 'done', buffer }, [buffer]);
}

function decodeClassicSvg(svg, key) {
    if (!/^[\x20-\x7e]+$/.test(key)) throw new Error('В читалке не найден ключ для SVG.');
    const digits = Array.from(key, char => char.charCodeAt(0)).join('');
    const start = svg.indexOf('>') + 1;
    let offset = 0;
    return svg.slice(0, start) + svg.slice(start).replace(/\d/g, digit =>
        String((Number(digit) - Number(digits[offset++ % digits.length]) + 10) % 10));
}

async function handleClassicWorkerMessage(data) {
    switch (data.action) {
        case 'initClassicEPUB':
            startEpub(data);
            self.postMessage({ action: 'initialized' });
            break;
        case 'addClassicEPUBPage':
            addEpubPage(data);
            self.postMessage({ action: 'pageAdded' });
            break;
        case 'finalizeClassicEPUB':
            await finalizeEpub();
            break;
        case 'addClassicPDFPage':
            addDecryptedSVGPage(await convertWebPImagesInSVG(decodeClassicSvg(data.svg, data.key)));
            self.postMessage({ action: 'pageAdded' });
            break;
        default:
            throw new Error('Неизвестная команда обработки страниц.');
    }
}
