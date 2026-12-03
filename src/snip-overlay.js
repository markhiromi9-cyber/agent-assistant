'use strict';

(function () {
  const bg = document.getElementById('bg');
  const selection = document.getElementById('selection');
  const sizeBadge = document.getElementById('size-badge');
  const modeTag = document.getElementById('mode-tag');
  const hintText = document.getElementById('hint-text');

  let baseTranslate = false;
  let shiftHeld = false;
  let locale = 'zh-CN';
  let scaleFactor = 1;
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let curX = 0;
  let curY = 0;
  let submitted = false;

  function effectiveTranslate() {
    return baseTranslate || shiftHeld;
  }

  function refreshHeader() {
    const tr = effectiveTranslate();
    document.body.classList.toggle('is-translate', tr);
    const en = locale === 'en';
    modeTag.textContent = tr
      ? (en ? '🌐 OCR + Translate' : '🌐 截图取字 + 翻译')
      : (en ? '📸 Screen OCR' : '📸 截图取字');
    hintText.textContent = en
      ? (tr ? 'Drag to capture & translate · Right-click / Esc to cancel' : 'Drag to extract text · Hold Shift to translate · Right-click / Esc to cancel')
      : (tr ? '拖动框选区域 · 松手识别并自动翻译 · 右键 / Esc 取消' : '拖动框选文字 · 松手识别 · 按住 Shift 直接翻译 · 右键 / Esc 取消');
  }

  function updateBox() {
    const left = Math.min(startX, curX);
    const top = Math.min(startY, curY);
    const width = Math.abs(curX - startX);
    const height = Math.abs(curY - startY);
    selection.style.left = `${left}px`;
    selection.style.top = `${top}px`;
    selection.style.width = `${width}px`;
    selection.style.height = `${height}px`;
    selection.style.display = 'block';
    document.body.classList.add('has-selection');

    const physW = Math.round(width * scaleFactor);
    const physH = Math.round(height * scaleFactor);
    sizeBadge.textContent = `${physW} × ${physH}`;
    sizeBadge.style.display = 'block';
    const badgeTop = top >= 32 ? top - 28 : Math.min(window.innerHeight - 28, top + height + 6);
    const badgeLeft = Math.min(window.innerWidth - 96, Math.max(8, left));
    sizeBadge.style.left = `${badgeLeft}px`;
    sizeBadge.style.top = `${badgeTop}px`;
  }

  function cancel() {
    if (submitted) return;
    submitted = true;
    window.snip?.cancel();
  }

  window.snip?.onInit(payload => {
    if (!payload || typeof payload !== 'object') return;
    baseTranslate = payload.autoTranslate === true;
    locale = payload.locale === 'en' ? 'en' : 'zh-CN';
    scaleFactor = Number.isFinite(payload.scaleFactor) && payload.scaleFactor > 0 ? payload.scaleFactor : (window.devicePixelRatio || 1);
    if (typeof payload.imageUrl === 'string' && payload.imageUrl) {
      bg.src = payload.imageUrl;
      bg.style.display = 'block';
    } else {
      bg.style.display = 'none';
    }
    refreshHeader();
  });

  document.addEventListener('pointerdown', e => {
    if (e.button === 2) { cancel(); return; }
    if (e.button !== 0 || submitted) return;
    dragging = true;
    shiftHeld = e.shiftKey === true;
    startX = curX = e.clientX;
    startY = curY = e.clientY;
    refreshHeader();
    updateBox();
  });

  document.addEventListener('pointermove', e => {
    if (!dragging || submitted) return;
    shiftHeld = e.shiftKey === true;
    curX = Math.max(0, Math.min(window.innerWidth, e.clientX));
    curY = Math.max(0, Math.min(window.innerHeight, e.clientY));
    refreshHeader();
    updateBox();
  });

  document.addEventListener('pointerup', e => {
    if (!dragging || e.button !== 0 || submitted) return;
    dragging = false;
    shiftHeld = e.shiftKey === true;
    const left = Math.min(startX, curX);
    const top = Math.min(startY, curY);
    const width = Math.abs(curX - startX);
    const height = Math.abs(curY - startY);
    if (width < 8 || height < 8) {
      selection.style.display = 'none';
      sizeBadge.style.display = 'none';
      document.body.classList.remove('has-selection');
      return;
    }
    submitted = true;
    const vw = Math.max(1, window.innerWidth);
    const vh = Math.max(1, window.innerHeight);
    window.snip?.submit({
      rx: left / vw,
      ry: top / vh,
      rw: width / vw,
      rh: height / vh,
      translate: effectiveTranslate(),
    });
  });

  document.addEventListener('contextmenu', e => {
    e.preventDefault();
    cancel();
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      e.preventDefault();
      cancel();
    } else if (e.key === 'Shift') {
      shiftHeld = true;
      refreshHeader();
    }
  });

  document.addEventListener('keyup', e => {
    if (e.key === 'Shift') {
      shiftHeld = false;
      refreshHeader();
    }
  });

  refreshHeader();
})();
