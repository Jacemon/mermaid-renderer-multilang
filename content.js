// Mermaid Diagram Renderer - Content Script

(function () {
  'use strict';

  // ---- 定数 ----

  const MERMAID_PATTERNS = [
    { selector: 'pre > code.language-mermaid', getParent: (el) => el.parentElement, classMatch: true },
    { selector: 'pre.language-mermaid', getParent: (el) => el, classMatch: true },
    { selector: 'code.language-mermaid', getParent: (el) => el, classMatch: true },
    { selector: 'div.mermaid', getParent: (el) => el, classMatch: true },
    { selector: 'pre.mermaid', getParent: (el) => el, classMatch: true },
    { selector: 'code.mermaid', getParent: (el) => el, classMatch: true },
    // クラスなし — コンテンツ検出 (Gemini, NotebookLM など)
    { selector: 'pre > code', getParent: (el) => el.parentElement, classMatch: false },
    { selector: 'pre', getParent: (el) => el, classMatch: false },
  ];

  const MERMAID_DIAGRAM_PATTERNS = [
    /^graph\s+(TD|TB|BT|RL|LR)\b/m,
    /^graph\s*\n/m,
    /^flowchart\s+(TD|TB|BT|RL|LR)\b/m,
    /^sequenceDiagram\b/m,
    /^classDiagram\b/m,
    /^stateDiagram(-v2)?\b/m,
    /^erDiagram\b/m,
    /^gantt\b/m,
    /^pie\b/m,
    /^gitGraph\b/m,
    /^mindmap\b/m,
    /^timeline\b/m,
    /^journey\b/m,
    /^quadrantChart\b/m,
    /^requirementDiagram\b/m,
    /^C4Context\b/m,
    /^C4Container\b/m,
    /^C4Component\b/m,
    /^xychart-beta\b/m,
    /^block-beta\b/m,
    /^architecture-beta\b/m,
  ];

  // ---- 状態 ----

  let mermaidInitialized = false;
  let diagramCounter = 0;

  let currentLang = localStorage.getItem('mermaid_ext_lang') || 'en';
  let i18n = {};
  let availableLangs = [];

  async function loadLocalization() {
    try {
      const url = chrome.runtime.getURL('localization.csv');
      const response = await fetch(url);
      const text = await response.text();
      const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
      if (lines.length === 0) return;
      const headers = lines[0].split(';');
      availableLangs = headers.slice(1);
      availableLangs.forEach(lang => { i18n[lang] = {}; });
      for (let i = 1; i < lines.length; i++) {
        const columns = lines[i].split(';');
        const key = columns[0];
        if (!key) continue;
        availableLangs.forEach((lang, langIdx) => {
          i18n[lang][key] = columns[langIdx + 1] || key;
        });
      }
      updateAllToolbarsLanguage();
    } catch (e) {
      i18n = { en: { fullscreen: 'Fullscreen', copy: 'Copy', reset: 'Reset', close: 'Close', switchLang: 'Language' } };
      availableLangs = ['en'];
    }
  }

  function updateAllToolbarsLanguage() {
    if (!i18n[currentLang]) return;
    document.querySelectorAll('.mermaid-ext-wrapper').forEach(wrapper => {
      const fsBtn = wrapper.querySelector('.mermaid-ext-fullscreen-btn');
      const cpBtn = wrapper.querySelector('.mermaid-ext-copy-btn');
      if (fsBtn) fsBtn.title = i18n[currentLang].fullscreen;
      if (cpBtn) cpBtn.title = i18n[currentLang].copy;
    });
  }

  // ---- 直列レンダリングキュー ----

  const renderQueue = [];
  let isRendering = false;

  function enqueueRender(fn) {
    renderQueue.push(fn);
    if (!isRendering) processQueue();
  }

  async function processQueue() {
    isRendering = true;
    while (renderQueue.length > 0) {
      const fn = renderQueue.shift();
      try { await fn(); } catch (_) { /* エラーはfn内でログ済み */ }
    }
    isRendering = false;
  }

  // ---- mermaid初期化 ----

  function initMermaid() {
    if (mermaidInitialized) return;
    try {
      mermaid.initialize({
        startOnLoad: false,
        theme: 'default',
        securityLevel: 'loose',
        fontFamily: 'trebuchet ms, verdana, arial, sans-serif',
      });
      mermaidInitialized = true;
    } catch (e) {
      console.error('[MermaidExt] Failed to initialize mermaid:', e);
    }
  }

  // ---- コード取得・検出・サニタイズ ----

  function getMermaidCode(element) {
    let code = (element.textContent || element.innerText || '').trim();
    // Markdownコードフェンスを除去: ```mermaid ... ``` または ``` ... ```
    const fenceMatch = code.match(/^(`{3,})(mermaid)?\s*\r?\n([\s\S]*?)\r?\n\1\s*$/);
    if (fenceMatch) {
      code = fenceMatch[3].trim();
    } else {
      code = code
        .replace(/^`{3,}(?:mermaid)?\s*\r?\n?/, '')
        .replace(/\r?\n?`{3,}\s*$/, '')
        .trim();
    }
    return code;
  }

  function isMermaidCode(code) {
    return code.length >= 5 && MERMAID_DIAGRAM_PATTERNS.some((re) => re.test(code));
  }

  /**
   * mermaidが解析できない構文を修正する
   * 例: NodeId[テキスト [4]] → NodeId["テキスト [4]"]
   */
  function sanitizeMermaidCode(code) {
    return code.split('\n').map((line) => {
      if (/^\s*(subgraph|classDef|linkStyle|style)\b/.test(line)) return line;
      return line.replace(
        /([\w\u3040-\u30FF\u4E00-\u9FFF]+)\[([^\]"]*\[[^\]]*\][^\]]*(?:\[[^\]]*\][^\]]*)*)\]/g,
        (_match, id, label) => `${id}["${label.replace(/"/g, '#quot;')}"]`
      );
    }).join('\n');
  }

  // ---- レンダリング ----

  async function renderMermaidElement(codeText, containerId) {
    const { svg } = await mermaid.render(containerId, sanitizeMermaidCode(codeText));
    return svg;
  }

  // ---- クリップボードコピー (PNG) ----

  /**
   * SVGをCanvasに描画してPNG Blobを生成する
   * blob: URLではなくdata: URIを使用してChrome拡張のCSP制限を回避する
   */
  function svgToPngBlob(svgEl) {
    return new Promise((resolve, reject) => {
      try {
        let svgData = new XMLSerializer().serializeToString(svgEl);
        if (!svgData.includes('xmlns=')) {
          svgData = svgData.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
        }
        const dataUri = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgData);
        const { width, height } = svgEl.getBoundingClientRect();
        const w = Math.max(width, 100);
        const h = Math.max(height, 100);

        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          const DPR = 2;
          canvas.width = w * DPR;
          canvas.height = h * DPR;
          const ctx = canvas.getContext('2d');
          ctx.scale(DPR, DPR);
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          canvas.toBlob(resolve, 'image/png');
        };
        img.onerror = reject;
        img.src = dataUri;
      } catch (e) { reject(e); }
    });
  }

  async function copyDiagramToClipboard(container, btn) {
    const svgEl = container.querySelector('svg');
    if (!svgEl) return;
    try {
      // ClipboardItemにPromise<Blob>を渡してユーザー操作コンテキストを維持する
      // (awaitで待つとコンテキストが失われClipboard APIが拒否される)
      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': svgToPngBlob(svgEl) }),
      ]);
      showCopyFeedback(btn, true);
    } catch (err) {
      console.error('[MermaidExt] Copy failed:', err);
      showCopyFeedback(btn, false);
    }
  }

  function showCopyFeedback(btn, success) {
    const original = btn.innerHTML;
    btn.innerHTML = success
      ? '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>'
      : '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>';
    btn.classList.add(success ? 'mermaid-ext-copy-success' : 'mermaid-ext-copy-error');
    setTimeout(() => {
      btn.innerHTML = original;
      btn.classList.remove('mermaid-ext-copy-success', 'mermaid-ext-copy-error');
    }, 1500);
  }

  // ---- ボタンイベント (Angular SPAのイベント横取り対策) ----

  function addButtonListeners(btn, handler) {
    // capture phaseで処理し、Angularより先にイベントを受け取る
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      e.stopImmediatePropagation();
      handler(e);
    }, true);
    // mousedown/pointerdownはpreventDefaultしない（clickが発火しなくなるため）
    for (const ev of ['mousedown', 'mouseup', 'pointerdown', 'pointerup']) {
      btn.addEventListener(ev, (e) => {
        e.stopPropagation();
        e.stopImmediatePropagation();
      }, true);
    }
    btn.addEventListener('touchend', (e) => {
      e.stopPropagation();
      e.stopImmediatePropagation();
      e.preventDefault(); // clickの二重発火を防ぐ
      handler(e);
    }, true);
  }

  // ---- インライン表示ウィジェット ----

  function createDiagramWrapper(svgContent, originalCode) {
    const wrapper = document.createElement('div');
    wrapper.className = 'mermaid-ext-wrapper';
    wrapper.dataset.mermaidCode = originalCode;

    const container = document.createElement('div');
    container.className = 'mermaid-ext-container';
    container.innerHTML = svgContent;

    const svgEl = container.querySelector('svg');
    if (svgEl) {
      svgEl.style.maxWidth = '100%';
      svgEl.style.height = 'auto';
    }

    const toolbar = document.createElement('div');
    toolbar.className = 'mermaid-ext-toolbar';

    const fullscreenBtn = document.createElement('button');
    fullscreenBtn.className = 'mermaid-ext-btn mermaid-ext-fullscreen-btn';
    fullscreenBtn.title = i18n[currentLang] ? i18n[currentLang].fullscreen : 'Fullscreen';
    fullscreenBtn.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"/></svg>';
    addButtonListeners(fullscreenBtn, () => openFullscreen(container));

    const copyBtn = document.createElement('button');
    copyBtn.className = 'mermaid-ext-btn mermaid-ext-copy-btn';
    copyBtn.title = i18n[currentLang] ? i18n[currentLang].copy : 'Copy';
    copyBtn.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z"/></svg>';
    addButtonListeners(copyBtn, () => copyDiagramToClipboard(container, copyBtn));

    toolbar.appendChild(copyBtn);
    toolbar.appendChild(fullscreenBtn);
    wrapper.appendChild(toolbar);
    wrapper.appendChild(container);

    wrapper.addEventListener('mouseenter', () => toolbar.classList.add('mermaid-ext-toolbar-visible'));
    wrapper.addEventListener('mouseleave', () => toolbar.classList.remove('mermaid-ext-toolbar-visible'));

    return wrapper;
  }

  // ---- 全画面オーバーレイ ----

  function createSvgCloneForFullscreen(svgEl) {
    const { width, height } = svgEl.getBoundingClientRect();
    const origW = Math.max(width, 100);
    const origH = Math.max(height, 100);

    // 画面サイズに合わせてスケール（上限なし、下限なし）
    const maxW = window.innerWidth * 0.92 - 48; // padding 24px × 2
    const maxH = window.innerHeight * 0.88 - 48;
    const scale = Math.min(maxW / origW, maxH / origH);
    const dispW = Math.round(origW * scale);
    const dispH = Math.round(origH * scale);

    const clone = svgEl.cloneNode(true);

    // viewBoxがない場合は元のサイズから設定（必須: これがないとSVGが描画されない）
    if (!clone.getAttribute('viewBox')) {
      clone.setAttribute('viewBox', `0 0 ${origW} ${origH}`);
    }
    // width/height属性を削除しCSSプロパティで指定する
    // 属性で固定px指定するとCSS transformによるズーム時にラスタライズされ粗くなる
    clone.removeAttribute('width');
    clone.removeAttribute('height');
    clone.removeAttribute('style');
    clone.style.setProperty('display', 'block', 'important');
    clone.style.setProperty('width', dispW + 'px', 'important');
    clone.style.setProperty('height', dispH + 'px', 'important');
    clone.style.setProperty('pointer-events', 'none', 'important');

    // 視覚スタイルはSVGに直接設定せずラッパーdivで管理する
    // (SVGにpaddingを設定するとレンダリングが崩れる)
    const wrapper = document.createElement('div');
    wrapper.style.setProperty('background', '#ffffff', 'important');
    wrapper.style.setProperty('border-radius', '8px', 'important');
    wrapper.style.setProperty('box-shadow', '0 8px 48px rgba(0,0,0,0.5)', 'important');
    wrapper.style.setProperty('padding', '24px', 'important');
    wrapper.style.setProperty('display', 'block', 'important');
    wrapper.style.setProperty('width', 'fit-content', 'important');
    wrapper.style.setProperty('line-height', '0', 'important');
    wrapper.appendChild(clone);
    return wrapper;
  }

  function openFullscreen(container) {
    const svgEl = container.querySelector('svg');
    if (!svgEl) return;
    if (document.querySelector('.mermaid-ext-overlay')) return;

    const viewerContent = createSvgCloneForFullscreen(svgEl);

    const overlay = document.createElement('div');
    overlay.className = 'mermaid-ext-overlay';
    overlay.style.setProperty('--hint-text', `"${i18n[currentLang] ? i18n[currentLang].hint : 'Drag: move | Wheel: zoom | Esc: close'}"`);

    const viewer = document.createElement('div');
    viewer.className = 'mermaid-ext-viewer';
    viewer.appendChild(viewerContent);

    const fsToolbar = document.createElement('div');
    fsToolbar.className = 'mermaid-ext-fs-toolbar';

    const fsCopyBtn = document.createElement('button');
    fsCopyBtn.className = 'mermaid-ext-btn mermaid-ext-copy-btn';
    fsCopyBtn.title = i18n[currentLang] ? i18n[currentLang].copy : 'Copy';
    fsCopyBtn.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z"/></svg>';
    addButtonListeners(fsCopyBtn, () => copyDiagramToClipboard(container, fsCopyBtn));

    const fsResetBtn = document.createElement('button');
    fsResetBtn.className = 'mermaid-ext-btn';
    fsResetBtn.title = i18n[currentLang] ? i18n[currentLang].reset : 'Reset';
    fsResetBtn.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M12 5V1L7 6l5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6H4c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z"/></svg>';
    addButtonListeners(fsResetBtn, () => resetTransform(state, viewer));

    const fsCloseBtn = document.createElement('button');
    fsCloseBtn.className = 'mermaid-ext-btn mermaid-ext-close-btn';
    fsCloseBtn.title = i18n[currentLang] ? i18n[currentLang].close : 'Close';
    fsCloseBtn.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>';
    addButtonListeners(fsCloseBtn, () => closeFullscreen(overlay));

    fsToolbar.appendChild(fsCopyBtn);
    fsToolbar.appendChild(fsResetBtn);
    fsToolbar.appendChild(fsCloseBtn);
    overlay.appendChild(fsToolbar);
    overlay.appendChild(viewer);

    const state = { scale: 1, translateX: 0, translateY: 0, isDragging: false, startX: 0, startY: 0 };

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeFullscreen(overlay);
    }, true);

    overlay.addEventListener('wheel', (e) => {
      e.preventDefault();
      e.stopPropagation();
      state.scale = Math.min(Math.max(state.scale * (e.deltaY > 0 ? 0.9 : 1.1), 0.1), 20);
      applyTransform(state, viewer);
    }, { passive: false, capture: true });

    viewer.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      state.isDragging = true;
      state.startX = e.clientX - state.translateX;
      state.startY = e.clientY - state.translateY;
      viewer.style.cursor = 'grabbing';
    }, true);

    overlay.addEventListener('mousemove', (e) => {
      if (!state.isDragging) return;
      state.translateX = e.clientX - state.startX;
      state.translateY = e.clientY - state.startY;
      applyTransform(state, viewer);
    }, { capture: true });

    overlay.addEventListener('mouseup', () => {
      if (state.isDragging) {
        state.isDragging = false;
        viewer.style.cursor = 'grab';
      }
    }, true);

    let lastTouchDist = null;
    viewer.addEventListener('touchstart', (e) => {
      e.stopPropagation();
      if (e.touches.length === 1) {
        state.isDragging = true;
        state.startX = e.touches[0].clientX - state.translateX;
        state.startY = e.touches[0].clientY - state.translateY;
      } else if (e.touches.length === 2) {
        state.isDragging = false;
        lastTouchDist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        );
      }
    }, true);

    viewer.addEventListener('touchmove', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.touches.length === 1 && state.isDragging) {
        state.translateX = e.touches[0].clientX - state.startX;
        state.translateY = e.touches[0].clientY - state.startY;
        applyTransform(state, viewer);
      } else if (e.touches.length === 2 && lastTouchDist !== null) {
        const dist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        );
        state.scale = Math.min(Math.max(state.scale * (dist / lastTouchDist), 0.1), 20);
        lastTouchDist = dist;
        applyTransform(state, viewer);
      }
    }, { passive: false, capture: true });

    viewer.addEventListener('touchend', () => {
      state.isDragging = false;
      lastTouchDist = null;
    }, true);

    const keyHandler = (e) => {
      if (e.key === 'Escape') {
        closeFullscreen(overlay);
        document.removeEventListener('keydown', keyHandler, true);
      }
    };
    document.addEventListener('keydown', keyHandler, true);
    overlay._keyHandler = keyHandler;

    document.documentElement.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('mermaid-ext-overlay-visible'));
  }

  function applyTransform({ translateX, translateY, scale }, viewer) {
    viewer.style.transform = `translate(${translateX}px, ${translateY}px) scale(${scale})`;
  }

  function resetTransform(state, viewer) {
    state.scale = 1;
    state.translateX = 0;
    state.translateY = 0;
    applyTransform(state, viewer);
  }

  function closeFullscreen(overlay) {
    overlay.classList.remove('mermaid-ext-overlay-visible');
    if (overlay._keyHandler) document.removeEventListener('keydown', overlay._keyHandler, true);
    setTimeout(() => overlay.parentNode?.removeChild(overlay), 200);
  }

  // ---- メインレンダリング ----

  function scheduleProcessElement(codeEl, parentEl, classMatch) {
    if (parentEl.dataset.mermaidExtQueued || codeEl.dataset.mermaidExtQueued) return;

    const code = getMermaidCode(codeEl);
    if (!code) return;
    if (!classMatch && !isMermaidCode(code)) return;

    parentEl.dataset.mermaidExtQueued = 'true';
    codeEl.dataset.mermaidExtQueued = 'true';

    enqueueRender(async () => {
      if (parentEl.dataset.mermaidExtProcessed) return;
      const id = `mermaid-ext-diagram-${++diagramCounter}`;
      try {
        const svg = await renderMermaidElement(code, id);
        const wrapper = createDiagramWrapper(svg, code);
        if (parentEl.parentNode) {
          parentEl.parentNode.insertBefore(wrapper, parentEl);
          parentEl.style.display = 'none';
          parentEl.dataset.mermaidExtProcessed = 'true';
        }
      } catch (err) {
        console.error('[MermaidExt] Render error:', err, '\nCode:', code.substring(0, 150));
        delete parentEl.dataset.mermaidExtQueued;
        delete codeEl.dataset.mermaidExtQueued;
        document.getElementById(id)?.remove();
      }
    });
  }

  function scanAndRender() {
    loadLocalization();
    initMermaid();
    for (const { selector, getParent, classMatch } of MERMAID_PATTERNS) {
      try {
        for (const el of document.querySelectorAll(selector)) {
          const parent = getParent(el);
          if (parent) scheduleProcessElement(el, parent, classMatch);
        }
      } catch (e) {
        console.warn('[MermaidExt] Selector error:', selector, e);
      }
    }
  }

  // ---- 初期スキャン & DOM監視 ----

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', scanAndRender);
  } else {
    scanAndRender();
  }

  const observer = new MutationObserver((mutations) => {
    const hasNewElements = mutations.some((m) =>
      [...m.addedNodes].some(
        (n) => n.nodeType === Node.ELEMENT_NODE && !n.classList?.contains('mermaid-ext-wrapper')
      )
    );
    if (hasNewElements) {
      clearTimeout(observer._timer);
      observer._timer = setTimeout(scanAndRender, 600);
    }
  });

  observer.observe(document.body, { childList: true, subtree: true });
  
  chrome.runtime.onMessage.addListener((request) => {
    if (request.action === 'changeLanguage') {
      currentLang = request.lang;
      localStorage.setItem('mermaid_ext_lang', currentLang);
      updateAllToolbarsLanguage();
    }
  });
})();
