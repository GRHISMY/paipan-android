// Read only the signed, same-origin APK associated with this deployment.
async function getPreview(url, version, signal, progress) {
  const bytes = version.bytes;
  const step = 1024 * 1024;
  if (url.origin !== location.origin || url.searchParams.get('v') !== String(version.code)
      || !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > 128 * step
      || !/^[a-f0-9]{64}$/.test(version.sha256)) throw Error('metadata');
  const file = new Uint8Array(bytes);
  let next = 0, received = 0;
  async function read(start, end) {
    for (let attempt = 0; ; attempt++) {
      const request = new AbortController();
      const cancel = () => request.abort();
      const timer = setTimeout(cancel, 45000);
      signal.addEventListener('abort', cancel, {once: true});
      try {
        if (signal.aborted) throw Error('cancelled');
        const res = await fetch(url, {
          headers: {Range: 'bytes=' + start + '-' + end},
          signal: request.signal, cache: 'no-store', redirect: 'error'
        });
        if (res.status !== 206 || res.headers.get('content-range') !== 'bytes ' + start + '-' + end + '/' + bytes) {
          request.abort();
          throw Error('range');
        }
        const block = new Uint8Array(await res.arrayBuffer());
        if (block.length !== end - start + 1) throw Error('length');
        file.set(block, start);
        received += block.length;
        progress(received, bytes);
        return;
      } catch (error) {
        if (signal.aborted || attempt >= 2 || error.message === 'range') throw error;
        await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)));
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
      }
    }
  }
  async function worker() {
    while (!signal.aborted && next < bytes) {
      const start = next;
      next += step;
      await read(start, Math.min(bytes, next) - 1);
    }
  }
  // Probe range support first. Avoid six full downloads if a proxy ignores Range.
  next = step;
  await read(0, Math.min(step, bytes) - 1);
  await Promise.all(Array.from({length: 6}, worker));
  if (signal.aborted || received !== bytes) throw Error('incomplete');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', file));
  const hash = Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
  if (signal.aborted || hash !== version.sha256) throw Error('integrity');
  return new Blob([file], {type: 'application/vnd.android.package-archive'});
}

function enableSplit() {
  const start = document.getElementById('split');
  const status = document.getElementById('transfer');
  const meter = document.getElementById('meter');
  const save = document.getElementById('save');
  const direct = document.querySelector('.primary');
  let current;
  start.hidden = false;
  start.addEventListener('click', async () => {
    if (current) {
      current.abort();
      return;
    }
    const control = new AbortController();
    current = control;
    status.textContent = '正在连接，请保持此页打开';
    start.textContent = '取消下载';
    meter.hidden = false;
    meter.value = 0;
    try {
      const version = await fetch('./version.json', {cache: 'no-store', signal: control.signal}).then(r => r.json());
      const begin = performance.now();
      const file = await getPreview(new URL(direct.href), version, control.signal, (count, size) => {
        const speed = count / 1024 / Math.max(1, (performance.now() - begin) / 1000);
        meter.value = count / size;
        status.textContent = count === size ? '正在校验安装包…'
          : Math.floor(count * 100 / size) + '% · ' + Math.round(speed) + ' KB/s · 请保持此页打开';
      });
      if (control.signal.aborted) throw Error('cancelled');
      save.href = URL.createObjectURL(file);
      save.hidden = false;
      start.hidden = true;
      status.textContent = '文件校验通过，请点「保存 APK」完成下载。';
    } catch (error) {
      const cancelled = control.signal.aborted;
      control.abort();
      status.textContent = cancelled ? '分段下载已取消。'
        : error.message === 'integrity' ? '文件校验未通过，请刷新后重试。'
        : '分段下载未完成，请使用上方普通下载或备用下载。';
    } finally {
      current = null;
      meter.hidden = true;
      start.textContent = '分段下载';
    }
  });
}

if (typeof document !== 'undefined' && window.crypto && crypto.subtle && window.AbortController && window.Blob) enableSplit();
