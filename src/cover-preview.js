'use strict';

// A picture of the report's cover for the editor, drawn by the real report
// renderer. The page is opened in a window nobody sees and closed again.
const { BrowserWindow } = require('electron');
const { renderReportHtml } = require('./export/report-renderer');

const WIDTH = 1280;
const HEIGHT = 720;
// Resolves once the pictures and characters on the cover are ready to be drawn.
const READY = `(async () => {
  await Promise.all([document.fonts.load('900 20px Head'), document.fonts.load('20px Num')]);
  await document.fonts.ready;
  const picture = document.querySelector('.pic');
  if (!picture) return;
  const image = new Image();
  image.src = getComputedStyle(picture).backgroundImage.slice(5, -2);
  await image.decode();
})()`;

// The cover only needs to know which chapters have something in them.
function coverDocument(project) {
  const filled = (block) => Boolean(block.mediaAssetId || block.left || block.right
    || String(block.content ?? '').replace(/<[^>]*>|&nbsp;/gu, '').trim());
  return {
    title: project.reportTitle || project.displayName,
    report: project.report,
    sections: (project.sections ?? []).map(({ title, blocks }) => ({
      title,
      blocks: (blocks ?? []).some(filled) ? [{ type: 'rich-text', content: '…' }] : [],
    })),
  };
}

async function renderCoverPreview(project) {
  const html = renderReportHtml(coverDocument(project), { opening: false });
  const window = new BrowserWindow({
    show: false,
    width: WIDTH,
    height: HEIGHT,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  try {
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    await window.loadURL(`data:text/html;charset=utf-8;base64,${Buffer.from(html).toString('base64')}`);
    await window.webContents.insertCSS('main,footer,.cover .next{display:none!important}');
    await window.webContents.executeJavaScript(READY);
    // Frames already on their way may still lack them, so take the last of several.
    let picture;
    window.webContents.on('paint', (_event, _area, image) => { picture = image; });
    for (let frame = 0; frame < 3 || !picture; frame += 1) {
      if (frame === 20) throw new Error('The cover was not drawn');
      window.webContents.invalidate();
      await new Promise((resolve) => { setTimeout(resolve, 100); });
    }
    return `data:image/jpeg;base64,${picture.toJPEG(88).toString('base64')}`;
  } finally {
    window.destroy();
  }
}

module.exports = { coverDocument, renderCoverPreview };
