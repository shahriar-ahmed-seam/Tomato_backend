import zlib from 'node:zlib';
import { promisify } from 'node:util';
import JSZip from 'jszip';
import { query } from '../db.js';

const gunzip = promisify(zlib.gunzip);

function escapeXml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function textToXhtml(title, text) {
  const paras = String(text || '')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${escapeXml(p).replace(/\n/g, '<br/>')}</p>`)
    .join('\n');

  return (
    `<?xml version="1.0" encoding="utf-8"?>\n` +
    `<!DOCTYPE html>\n` +
    `<html xmlns="http://www.w3.org/1999/xhtml" lang="en">\n` +
    `<head><meta charset="utf-8" /><title>${escapeXml(title)}</title></head>\n` +
    `<body><h1>${escapeXml(title)}</h1>\n${paras}\n</body></html>`
  );
}

function coverXhtml(title, imgHref) {
  return (
    `<?xml version="1.0" encoding="utf-8"?>\n` +
    `<!DOCTYPE html>\n` +
    `<html xmlns="http://www.w3.org/1999/xhtml" lang="en">\n` +
    `<head><meta charset="utf-8" /><title>${escapeXml(title)}</title></head>\n` +
    `<body style="margin:0;padding:0;text-align:center;">` +
    `<img src="${escapeXml(imgHref)}" alt="Cover" style="max-width:100%;height:auto;"/>` +
    `</body></html>`
  );
}

/**
 * Try to download a cover image from a URL.
 * Returns { bytes, mediaType, fileName } or null on failure.
 */
async function fetchCoverImage(coverUrl) {
  if (!coverUrl) return null;
  try {
    const res = await fetch(coverUrl, {
      headers: { 'user-agent': 'TomatoReader-API/1.0' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;

    const contentType = res.headers.get('content-type') || 'image/jpeg';
    const ext = contentType.includes('png') ? 'png' : contentType.includes('webp') ? 'webp' : 'jpg';
    const bytes = Buffer.from(await res.arrayBuffer());

    return { bytes, mediaType: contentType.split(';')[0], fileName: `cover.${ext}` };
  } catch {
    console.warn('[EPUB] Failed to fetch cover image:', coverUrl);
    return null;
  }
}

/**
 * Build an EPUB for the given novel and return it as a Buffer.
 *
 * @param {string} novelId - The novel ID
 * @param {object} [options]
 * @param {number} [options.fromChapter] - Start chapter number (inclusive)
 * @param {number} [options.toChapter] - End chapter number (inclusive)
 * @returns {Promise<{ buffer: Buffer, title: string }>}
 */
export async function buildNovelEpub(novelId, { fromChapter, toChapter } = {}) {
  // Fetch novel metadata
  const novelRes = await query('SELECT * FROM novels WHERE id = $1', [novelId]);
  if (novelRes.rows.length === 0) {
    throw new Error('Novel not found');
  }
  const novel = novelRes.rows[0];

  // Fetch chapter metadata + content (only chapters that have been downloaded)
  let chapterQuery = `
    SELECT cm.chapter_number, cm.title, cc.content_en
    FROM chapter_meta cm
    INNER JOIN chapter_content cc ON cc.chapter_id = cm.id
    WHERE cm.novel_id = $1
  `;
  const params = [novelId];

  if (fromChapter != null) {
    params.push(fromChapter);
    chapterQuery += ` AND cm.chapter_number >= $${params.length}`;
  }
  if (toChapter != null) {
    params.push(toChapter);
    chapterQuery += ` AND cm.chapter_number <= $${params.length}`;
  }

  chapterQuery += ' ORDER BY cm.chapter_number';

  const chapterRes = await query(chapterQuery, params);

  if (chapterRes.rows.length === 0) {
    throw new Error('No downloaded chapters found for this novel. Download chapters first.');
  }

  // Decompress chapter content
  const chapters = [];
  for (const row of chapterRes.rows) {
    const text = (await gunzip(row.content_en)).toString('utf8');
    chapters.push({
      number: row.chapter_number,
      title: row.title || `Chapter ${row.chapter_number}`,
      content: text,
    });
  }

  // Build EPUB
  const zip = new JSZip();
  const uuid = `tomato-${novelId}-${Date.now()}`;
  const novelTitle = novel.title || `Novel ${novelId}`;

  // mimetype (must be STORE, not deflated — EPUB spec requirement)
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });

  // META-INF/container.xml
  zip.folder('META-INF').file(
    'container.xml',
    `<?xml version="1.0"?>` +
      `<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">` +
      `<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>` +
      `</container>`
  );

  const oebps = zip.folder('OEBPS');
  oebps.folder('Styles').file('style.css', 'body{font-family:serif;line-height:1.6;margin:1em;}');

  const manifestItems = [
    `<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`,
    `<item id="style" href="Styles/style.css" media-type="text/css"/>`,
  ];
  const spineItems = [];

  // Metadata page
  oebps.folder('Text').file(
    'meta.xhtml',
    `<?xml version="1.0" encoding="utf-8"?>\n` +
      `<!DOCTYPE html>\n` +
      `<html xmlns="http://www.w3.org/1999/xhtml" lang="en">\n` +
      `<head><meta charset="utf-8" /><title>Metadata</title></head>\n` +
      `<body><h1>${escapeXml(novelTitle)}</h1>` +
      (novel.description ? `<p>${escapeXml(novel.description).replace(/\n/g, '<br/>')}</p>` : '') +
      `</body></html>`
  );
  manifestItems.push(`<item id="meta" href="Text/meta.xhtml" media-type="application/xhtml+xml"/>`);
  spineItems.push(`<itemref idref="meta"/>`);

  // Cover image
  let coverHref = '';
  const cover = await fetchCoverImage(novel.cover_url);
  if (cover) {
    const imgPath = `Images/${cover.fileName}`;
    coverHref = imgPath;
    oebps.folder('Images').file(cover.fileName, cover.bytes);
    manifestItems.push(`<item id="cover-image" href="${escapeXml(imgPath)}" media-type="${escapeXml(cover.mediaType)}"/>`);

    oebps.folder('Text').file('cover.xhtml', coverXhtml(novelTitle, `../${imgPath}`));
    manifestItems.push(`<item id="cover" href="Text/cover.xhtml" media-type="application/xhtml+xml"/>`);
    spineItems.unshift(`<itemref idref="cover"/>`);
  }

  // Chapters
  const chapterItems = [];
  for (let i = 0; i < chapters.length; i++) {
    const c = chapters[i];
    const cNum = c.number;
    const file = `Text/chapter${String(cNum).padStart(4, '0')}.xhtml`;
    oebps.file(file, textToXhtml(c.title, c.content));
    const id = `chap${cNum}`;
    chapterItems.push({ id, href: file, title: c.title });
    manifestItems.push(`<item id="${escapeXml(id)}" href="${escapeXml(file)}" media-type="application/xhtml+xml"/>`);
    spineItems.push(`<itemref idref="${escapeXml(id)}"/>`);
  }

  // toc.ncx
  oebps.file(
    'toc.ncx',
    `<?xml version="1.0" encoding="UTF-8"?>` +
      `<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">` +
      `<head>` +
      `<meta name="dtb:uid" content="${escapeXml(uuid)}"/>` +
      `<meta name="dtb:depth" content="1"/>` +
      `<meta name="dtb:totalPageCount" content="0"/>` +
      `<meta name="dtb:maxPageNumber" content="0"/>` +
      `</head>` +
      `<docTitle><text>${escapeXml(novelTitle)}</text></docTitle>` +
      `<navMap>` +
      chapterItems
        .map((it, idx) => {
          const order = idx + 1;
          return (
            `<navPoint id="navPoint-${order}" playOrder="${order}">` +
            `<navLabel><text>${escapeXml(it.title)}</text></navLabel>` +
            `<content src="${escapeXml(it.href)}"/>` +
            `</navPoint>`
          );
        })
        .join('') +
      `</navMap>` +
      `</ncx>`
  );

  // content.opf
  const metadata =
    `<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">` +
    `<dc:identifier id="BookId">${escapeXml(uuid)}</dc:identifier>` +
    `<dc:title>${escapeXml(novelTitle)}</dc:title>` +
    `<dc:language>en</dc:language>` +
    (coverHref ? `<meta name="cover" content="cover-image"/>` : '') +
    `</metadata>`;

  oebps.file(
    'content.opf',
    `<?xml version="1.0" encoding="UTF-8"?>` +
      `<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="BookId" version="2.0">` +
      metadata +
      `<manifest>${manifestItems.join('')}</manifest>` +
      `<spine toc="ncx">${spineItems.join('')}</spine>` +
      `</package>`
  );

  const buffer = await zip.generateAsync({ type: 'nodebuffer' });

  return {
    buffer,
    title: novelTitle,
    chapterCount: chapters.length,
  };
}
