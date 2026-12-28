// Measures why a report is slow to open on Windows. Changes nothing: the
// reports are only read, the test copies are written to a temporary folder and removed.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const place = process.argv[2] || path.join(__dirname, '..');
const scanner = process.env.CHECK_SCANNER || 'C:\\Program Files\\Windows Defender\\MpCmdRun.exe';
const seconds = (work) => { const from = process.hrtime.bigint(); work(); return Number(process.hrtime.bigint() - from) / 1e9; };
const MB = (bytes) => `${Math.round(bytes / 1e6)} MB`;
const say = (...parts) => console.log(...parts);

function reports(folder, found = [], depth = 0) {
  let entries = [];
  try { entries = fs.readdirSync(folder, { withFileTypes: true }); } catch { return found; }
  for (const entry of entries) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) { if (depth < 7 && !['node_modules', '.git', '.tmp', '.runtime'].includes(entry.name)) reports(full, found, depth + 1); }
    else if (/\.html?$/iu.test(entry.name)) { const { size } = fs.statSync(full); if (size > 20e6) found.push({ full, size }); }
  }
  return found;
}

const isFile = fs.existsSync(place) && fs.statSync(place).isFile();
const list = isFile ? [{ full: place, size: fs.statSync(place).size }] : reports(place);
if (list.length === 0) { say('找不到超過 20 MB 的報告。請在指令最後面空一格，再把報告檔拖進視窗。'); process.exit(1); }
list.sort((a, b) => b.size - a.size);

say('\n[1] 開檔後多久讀得到第一段（只列編號，不列檔名）');
const start = Buffer.alloc(65536);
for (const [index, { full, size }] of list.slice(0, 25).entries()) {
  const read = () => { const fd = fs.openSync(full, 'r'); fs.readSync(fd, start, 0, start.length, 0); fs.closeSync(fd); };
  say(`  報告 ${index + 1}（${MB(size)}）：第一次 ${seconds(read).toFixed(2)} 秒，第二次 ${seconds(read).toFixed(2)} 秒`);
}

say('\n[2] 電腦上的防毒');
const products = spawnSync('powershell', ['-NoProfile', '-Command', '(Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntiVirusProduct).displayName -join ", "'], { encoding: 'utf8' });
say(`  ${products.stdout?.trim() || '讀不到'}`);

say('\n[3] 防毒掃描同一份內容、不同包法要多久（約一分鐘）');
if (!fs.existsSync(scanner)) { say('  找不到 Windows 內建防毒的掃描程式，這段略過。'); process.exit(0); }
const target = list.find(({ size }) => size < 400e6) || list[list.length - 1];
const html = fs.readFileSync(target.full, 'latin1');
const pieces = [...html.matchAll(/<script type="application\/octet-stream"[^>]*>([^<]*)<\/script>/gu)];
if (pieces.length === 0) { say('  這份報告裡沒有內嵌影片，請換一份。'); process.exit(1); }
const last = pieces[pieces.length - 1];
const head = html.slice(0, pieces[0].index);
const tail = html.slice(last.index + last[0].length);
const text = pieces.map((piece) => piece[1]);
const video = Buffer.concat(text.map((piece) => Buffer.from(piece, 'base64')));
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'report-check-'));
try {
  const variants = [
    ['空白小檔（掃描程式本身的時間）', 'a.html', [Buffer.from('<!doctype html><p>1')]],
    ['現在的報告', 'b.html', [Buffer.from(html, 'latin1')]],
    ['報告去掉影片', 'c.html', [Buffer.from(head + tail, 'latin1')]],
    ['影片文字合成一大段', 'd.html', [Buffer.from(`${head}<script type="application/octet-stream">${text.join('')}</script>${tail}`, 'latin1')]],
    ['影片文字放在註解裡', 'e.html', [Buffer.from(`${head}<!--${text.join('')}-->${tail}`, 'latin1')]],
    ['影片用原始資料放在網頁最後', 'f.html', [Buffer.from(`${head}${tail}<!--`, 'latin1'), video]],
    ['只有影片原始資料', 'g.mp4', [video]],
  ];
  for (const [name, file, parts] of variants) {
    const full = path.join(folder, file);
    fs.writeFileSync(full, Buffer.concat(parts));
    let result;
    const time = seconds(() => { result = spawnSync(scanner, ['-Scan', '-ScanType', '3', '-File', full, '-DisableRemediation'], { encoding: 'utf8' }); });
    say(`  ${name}（${MB(fs.statSync(full).size)}）：${time.toFixed(1)} 秒${result.status === 0 ? '' : `（代碼 ${result.status}）`}`);
  }
} finally {
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10 });
}
say('\n完成。請把整段結果貼給我。\n');
