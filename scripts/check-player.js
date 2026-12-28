// Measures how this computer decodes and copies the pictures of a video, the
// way the generator does. Changes nothing. Run: npx electron scripts/check-player.js [video]
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow } = require('electron');

const root = path.join(__dirname, '..');
const say = (text) => console.log(text);
function videos(folder, found = [], depth = 0) {
  let entries = [];
  try { entries = fs.readdirSync(folder, { withFileTypes: true }); } catch { return found; }
  for (const entry of entries) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) { if (depth < 7 && !['node_modules', '.git', '.tmp', '.runtime', 'test'].includes(entry.name)) videos(full, found, depth + 1); }
    else if (/\.(?:mp4|mov|m4v)$/iu.test(entry.name)) { const { size, mtimeMs } = fs.statSync(full); found.push({ full, size, mtimeMs }); }
  }
  return found;
}

async function measure(url, size) {
  const { readFrameTable } = window.pitchingDirectVideo;
  const blob = { size, slice: (from, to) => ({ arrayBuffer: () => fetch(url, { headers: { Range: `bytes=${from}-${Math.min(to, size) - 1}` } }).then((response) => response.arrayBuffer()) }) };
  const table = await readFrameTable(blob);
  const samples = table.samples.slice(0, 150);
  const chunks = [];
  for (const sample of samples) chunks.push(new EncodedVideoChunk({ type: sample.key ? 'key' : 'delta', timestamp: sample.position * 1000, data: await blob.slice(sample.at, sample.at + sample.size).arrayBuffer() }));
  const lines = [`${table.config.codec} ${table.config.codedWidth}x${table.config.codedHeight}, ${table.frames.length} 幀, ${table.groups.length} 組`];
  for (const [name, wish] of [['顯示卡解碼', 'prefer-hardware'], ['一般解碼', 'prefer-software']]) {
    const config = { ...table.config, hardwareAcceleration: wish };
    if (!(await VideoDecoder.isConfigSupported(config)).supported) { lines.push(`${name}：不支援`); continue; }
    const waits = []; const failures = new Set(); let copied = 0; let out = 0; let first = 0; let format = ''; let copyTime = 0; let drawTime = 0;
    const canvas = document.createElement('canvas'); [canvas.width, canvas.height] = table.size;
    const context = canvas.getContext('2d', { alpha: false });
    const from = performance.now();
    const decoder = new VideoDecoder({
      error: (error) => failures.add(`解碼：${error.message}`),
      output: (picture) => {
        out += 1; first ||= performance.now() - from; format = picture.format;
        if (out % 10 !== 0) { picture.close(); return; }
        const at = performance.now(); context.drawImage(picture, 0, 0, canvas.width, canvas.height); drawTime += performance.now() - at;
        const start = performance.now();
        const copy = createImageBitmap(picture, { resizeWidth: 320, resizeHeight: 180, resizeQuality: 'low' })
          .then((small) => { copied += 1; copyTime += performance.now() - start; small.close(); }, (error) => failures.add(`存小圖：${error.message}`));
        waits.push(Promise.race([copy, new Promise((resolve) => setTimeout(() => { resolve(); }, 3000))]).finally(() => picture.close()));
      },
    });
    decoder.configure(config);
    for (const chunk of chunks) decoder.decode(chunk);
    await Promise.race([decoder.flush().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 15000))]);
    const time = performance.now() - from;
    await Promise.all(waits);
    lines.push(`${name}：${out}/${chunks.length} 幀共 ${Math.round(time)} 毫秒，第一張 ${Math.round(first)}，格式 ${format}；存小圖 ${copied}/${waits.length} 成功，平均 ${Math.round(copyTime / (copied || 1))} 毫秒；顯示平均 ${Math.round(drawTime / (waits.length || 1))} 毫秒${failures.size ? `；錯誤：${[...failures].join('、')}` : ''}`);
    if (decoder.state !== 'closed') decoder.close();
  }
  return lines.join('\n  ');
}

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'player-check-'));
app.setPath('userData', folder);
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const named = process.argv.slice(2).find((entry) => /\.(?:mp4|mov|m4v)$/iu.test(entry) && fs.existsSync(entry));
  const list = named ? [{ full: named, size: fs.statSync(named).size }] : videos(root).sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, 3);
  const features = app.getGPUFeatureStatus();
  say(`\n[1] 顯示卡：${['gpu_compositing', '2d_canvas', 'video_decode', 'rasterization'].map((key) => `${key}=${features[key]}`).join('，')}`);
  say('\n[2] 影片（不列檔名）');
  if (list.length === 0) say('  找不到影片。');
  const page = path.join(folder, 'page.html');
  fs.writeFileSync(page, `<!doctype html><meta charset="utf-8"><script src="${pathToFileURL(path.join(root, 'src', 'export', 'direct-video.js')).href}"></script>`);
  const window = new BrowserWindow({ width: 500, height: 300, webPreferences: { sandbox: true, webSecurity: false } });
  await window.loadFile(page);
  for (const { full, size } of list) {
    try { say(`  ${await window.webContents.executeJavaScript(`(${measure})(${JSON.stringify(pathToFileURL(full).href)}, ${size})`)}\n`); } catch (error) { say(`  量不到：${error.message}`); }
  }
  say('完成。請把整段結果貼給我。\n');
  window.destroy();
  app.exit(0);
});
app.on('quit', () => { try { fs.rmSync(folder, { recursive: true, force: true }); } catch { /* The system clears its temporary folder. */ } });
