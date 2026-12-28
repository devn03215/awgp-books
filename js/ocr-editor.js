/**
 * In-browser OCR review: page-wise cloud save, resume later, submit whole book once.
 */
(function () {
  function t(key, fallback) {
    return (window.AWGP_BOOKS_t || function (k, f) { return f != null ? f : k; })(key, fallback);
  }

  function withLang(href) {
    return (window.AWGP_BOOKS_withLang || function (h) { return h; })(href, window.AWGP_BOOKS_LANG);
  }

  function readBookId() {
    var params = new URLSearchParams(window.location.search);
    var fromQuery = (params.get('id') || '').trim();
    if (fromQuery) return fromQuery;
    var hash = (window.location.hash || '').replace(/^#/, '');
    if (hash.indexOf('id=') === 0) return decodeURIComponent(hash.slice(3)).trim();
    if (/^[0-9a-f-]{36}$/i.test(hash)) return hash;
    return '';
  }

  var bookId = readBookId();
  var config = null;
  var book = null;
  var zip = null;
  var pages = [];
  var current = 0;
  var blobUrls = {};
  var saveTimer = 0;
  var cloudTimer = 0;
  var dirty = false;
  var reviewed = {};
  var cloudSaveChain = Promise.resolve();
  var NAME_KEY = 'awgp-ocr-volunteer-name';

  var els = {
    title: document.getElementById('book-title'),
    back: document.getElementById('back-link'),
    stage: document.getElementById('stage'),
    loadMsg: document.getElementById('load-msg'),
    progress: document.getElementById('progress-fill'),
    workspace: document.getElementById('workspace'),
    img: document.getElementById('page-img'),
    noImage: document.getElementById('no-image'),
    text: document.getElementById('page-text'),
    pageLabel: document.getElementById('page-label'),
    prev: document.getElementById('prev-btn'),
    next: document.getElementById('next-btn'),
    name: document.getElementById('volunteer-name'),
    submit: document.getElementById('submit-btn'),
    status: document.getElementById('save-status'),
    translitWrap: document.getElementById('translit-wrap'),
    translitLang: document.getElementById('translit-lang'),
    translitHint: document.getElementById('translit-hint')
  };

  var TRANSLIT_KEY = 'awgp-ocr-translit-lang';
  var translitControl = null;
  var translitCode = '';

  function catalogUrl(file) {
    var scripts = document.getElementsByTagName('script');
    var src = '';
    for (var i = 0; i < scripts.length; i++) {
      if ((scripts[i].src || '').indexOf('ocr-editor.js') !== -1) {
        src = scripts[i].src;
        break;
      }
    }
    var url = new URL('../' + file, src || window.location.href);
    try {
      var v = src ? new URL(src).searchParams.get('v') : '';
      if (v) url.searchParams.set('v', v);
    } catch (e) {}
    return url.href;
  }

  els.back.setAttribute('href', withLang(catalogUrl('index.html')));

  function setStatus(msg, kind) {
    els.status.textContent = msg || '';
    els.status.className = 'status-line' + (kind ? ' ' + kind : '');
  }

  function volunteerName() {
    return (els.name.value || '').trim();
  }

  function bookInputLang() {
    var lang = String((book && book.language) || '').toLowerCase();
    if (lang === 'hindi' || lang === 'hi') return 'hi';
    if (lang === 'gujarati' || lang === 'gu') return 'gu';
    if (lang === 'marathi' || lang === 'mr') return 'mr';
    return '';
  }

  function inputLangLabel(code) {
    if (code === 'hi') return t('lang.hindi', 'Hindi');
    if (code === 'gu') return t('lang.gujarati', 'Gujarati');
    if (code === 'mr') return t('lang.marathi', 'Marathi');
    return code;
  }

  function googleDestCode(code) {
    if (!window.google || !google.elements || !google.elements.transliteration) return null;
    var C = google.elements.transliteration.LanguageCode;
    if (code === 'hi') return C.HINDI;
    if (code === 'gu') return C.GUJARATI;
    if (code === 'mr') return C.MARATHI;
    return null;
  }

  function loadGoogleTransliteration() {
    return new Promise(function (resolve, reject) {
      if (window.google && google.elements && google.elements.transliteration) {
        resolve();
        return;
      }
      var autoload = encodeURIComponent(JSON.stringify({
        modules: [{ name: 'elements', version: '1', packages: ['transliteration'] }]
      }));
      var s = document.createElement('script');
      s.src = 'https://www.google.com/jsapi?autoload=' + autoload;
      s.async = true;
      s.onerror = function () { reject(new Error('jsapi')); };
      var tries = 0;
      s.onload = function () {
        function wait() {
          if (window.google && google.elements && google.elements.transliteration) {
            resolve();
            return;
          }
          tries += 1;
          if (tries > 40) {
            reject(new Error('jsapi'));
            return;
          }
          setTimeout(wait, 50);
        }
        wait();
      };
      document.head.appendChild(s);
    });
  }

  function currentTranslitCode() {
    return (els.translitLang && els.translitLang.value) || translitCode || '';
  }

  function applyTranslitState() {
    var code = currentTranslitCode();
    translitCode = code;
    els.text.setAttribute('lang', code || 'en');
    if (els.translitWrap) els.translitWrap.hidden = false;
    if (els.translitHint) {
      els.translitHint.hidden = false;
      if (!code) {
        els.translitHint.textContent = t('edit.translitHintOff').replace('__LANG__', t('lang.hindi', 'Hindi'));
      } else {
        els.translitHint.textContent = t('edit.translitHintOn').replace('__LANG__', inputLangLabel(code));
      }
    }
    if (!translitControl) return;
    var dest = googleDestCode(code);
    if (!code || !dest) {
      translitControl.disableTransliteration();
      return;
    }
    try {
      translitControl.setLanguagePair(
        google.elements.transliteration.LanguageCode.ENGLISH,
        dest
      );
    } catch (e) {}
    translitControl.enableTransliteration();
  }

  function ensureTranslitControl(code) {
    if (!code) {
      applyTranslitState();
      return Promise.resolve();
    }
    return loadGoogleTransliteration().then(function () {
      var dest = googleDestCode(code);
      if (!dest) return;
      if (!translitControl) {
        translitControl = new google.elements.transliteration.TransliterationControl({
          sourceLanguage: google.elements.transliteration.LanguageCode.ENGLISH,
          destinationLanguage: [dest],
          transliterationEnabled: true,
          shortcutKey: 'ctrl+g'
        });
        translitControl.makeTransliteratable(['page-text']);
      }
      applyTranslitState();
    }).catch(function () {
      if (els.translitHint) {
        els.translitHint.hidden = false;
        els.translitHint.textContent = t('edit.translitUnavailable');
      }
    });
  }

  function setupTransliteration() {
    translitCode = bookInputLang();
    try {
      var stored = localStorage.getItem(TRANSLIT_KEY);
      if (stored === 'hi' || stored === 'gu' || stored === 'mr' || stored === '') {
        translitCode = stored;
      }
    } catch (e) {}
    if (els.translitLang) els.translitLang.value = translitCode;
    applyTranslitState();
    return ensureTranslitControl(translitCode);
  }

  function packageVersion() {
    if (!book || !book.download_url) return '';
    try {
      return new URL(book.download_url, window.location.href).searchParams.get('v') || '';
    } catch (e) {
      return '';
    }
  }

  function savedMatchesPackage(saved) {
    if (!saved) return false;
    var v = packageVersion();
    if (!v) return true;
    return saved.zipV === v;
  }

  function draftKey() {
    return 'awgp-ocr-edit:' + bookId;
  }

  function reviewedList() {
    return Object.keys(reviewed)
      .map(function (k) { return Number(k); })
      .filter(function (n) { return n > 0; })
      .sort(function (a, b) { return a - b; });
  }

  function reviewedCount() {
    return reviewedList().length;
  }

  function markReviewed(pageNum) {
    if (pageNum) reviewed[String(pageNum)] = true;
  }

  function applyReviewed(list) {
    if (!list || !list.length) return;
    list.forEach(function (n) {
      var num = Number(n);
      if (num > 0) reviewed[String(num)] = true;
    });
  }

  function persistDraft() {
    try {
      if (pages[current]) pages[current].text = els.text.value;
      var body = {};
      pages.forEach(function (p) { body[String(p.n)] = p.text; });
      localStorage.setItem(draftKey(), JSON.stringify({
        pages: body,
        reviewed: reviewedList(),
        lastPage: pages[current] ? pages[current].n : 1,
        name: volunteerName(),
        zipV: packageVersion(),
        at: Date.now()
      }));
      var name = volunteerName();
      if (name.length >= 2) {
        try { localStorage.setItem(NAME_KEY, name); } catch (e2) {}
      }
      return true;
    } catch (e) {
      setStatus(t('edit.draftSaveFailed'), 'error');
      return false;
    }
  }

  function progressStatus(kind) {
    updatePageLabel();
    var done = reviewedCount();
    var total = pages.length;
    var pageN = pages[current] ? pages[current].n : 1;
    if (volunteerName().length < 2) {
      setStatus(t('edit.enterNameToCloud'), kind || '');
      return;
    }
    setStatus(
      t('edit.pageSavedCloud')
        .replace('__PAGE__', String(pageN))
        .replace('__DONE__', String(done))
        .replace('__TOTAL__', String(total)),
      kind || 'ok'
    );
  }

  function authHeaders() {
    return {
      apikey: config.supabaseAnonKey,
      Authorization: 'Bearer ' + config.supabaseAnonKey
    };
  }

  function postForm(form) {
    return fetch(config.submitOcrCorrectedUrl, {
      method: 'POST',
      headers: authHeaders(),
      body: form
    }).then(function (r) {
      return r.json().then(function (body) {
        if (!r.ok) throw new Error(body.error || t('msg.uploadHttpFailed').replace('__STATUS__', String(r.status)));
        return body;
      });
    });
  }

  function saveCloud() {
    if (!pages.length || !config || !config.submitOcrCorrectedUrl) return Promise.resolve();
    if (volunteerName().length < 2) {
      persistDraft();
      progressStatus();
      return Promise.resolve();
    }
    persistDraft();
    var name = volunteerName();
    var pageN = pages[current] ? pages[current].n : 1;
    markReviewed(pageN);
    var blob = new Blob([joinPages()], { type: 'text/plain;charset=utf-8' });
    var file = new File([blob], 'ocr-in-progress.txt', { type: 'text/plain' });
    var form = new FormData();
    form.append('stage', 'progress');
    form.append('book_id', bookId);
    form.append('submitted_by', name);
    form.append('last_page', String(pageN));
    form.append('reviewed', JSON.stringify(reviewedList()));
    form.append('zip_v', packageVersion());
    form.append('file', file, 'ocr-in-progress.txt');
    cloudSaveChain = cloudSaveChain.then(function () {
      return postForm(form).then(function () {
        dirty = false;
        progressStatus('ok');
      }).catch(function () {
        setStatus(t('edit.cloudSaveFailed'), 'error');
      });
    });
    return cloudSaveChain;
  }

  function scheduleSave() {
    dirty = true;
    if (pages[current]) markReviewed(pages[current].n);
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      persistDraft();
      progressStatus();
    }, 400);
    clearTimeout(cloudTimer);
    cloudTimer = setTimeout(function () { saveCloud(); }, 1500);
  }

  function fetchProgress() {
    if (!config || !config.submitOcrCorrectedUrl) return Promise.resolve(null);
    var url = config.submitOcrCorrectedUrl +
      (config.submitOcrCorrectedUrl.indexOf('?') >= 0 ? '&' : '?') +
      'book_id=' + encodeURIComponent(bookId);
    return fetch(url, { cache: 'no-store', headers: authHeaders() })
      .then(function (r) {
        if (r.status === 404) return null;
        return r.json().then(function (body) {
          if (!r.ok) return null;
          return body && body.progress ? body.progress : null;
        });
      })
      .catch(function () { return null; });
  }

  function parsePages(text) {
    var re = /===== PAGE (\d+) =====/g;
    var matches = [];
    var m;
    while ((m = re.exec(text))) {
      matches.push({ n: Number(m[1]), index: m.index, end: m.index + m[0].length });
    }
    if (!matches.length) {
      return [{ n: 1, text: String(text || '').trim() }];
    }
    var out = [];
    for (var i = 0; i < matches.length; i++) {
      var start = matches[i].end;
      var end = i + 1 < matches.length ? matches[i + 1].index : text.length;
      out.push({
        n: matches[i].n,
        text: text.slice(start, end).replace(/^\s+|\s+$/g, '')
      });
    }
    return out;
  }

  function joinPages() {
    return pages
      .map(function (p) {
        return '===== PAGE ' + p.n + ' =====\n\n' + (p.text || '') + '\n';
      })
      .join('\n');
  }

  function applyPageMap(map) {
    if (!map) return false;
    var changed = false;
    pages.forEach(function (p) {
      var key = String(p.n);
      if (Object.prototype.hasOwnProperty.call(map, key)) {
        p.text = map[key];
        changed = true;
      }
    });
    return changed;
  }

  function applyParsedPages(list) {
    if (!list || !list.length) return false;
    var map = {};
    list.forEach(function (p) { map[String(p.n)] = p.text; });
    return applyPageMap(map);
  }

  function pageIndexForNumber(n) {
    for (var i = 0; i < pages.length; i++) {
      if (pages[i].n === n) return i;
    }
    return 0;
  }

  function findZipEntry(zipFile, matcher) {
    var names = Object.keys(zipFile.files);
    for (var i = 0; i < names.length; i++) {
      var entry = zipFile.files[names[i]];
      if (entry.dir) continue;
      var path = names[i].replace(/\\/g, '/');
      if (matcher(path, path.split('/').pop() || '')) return entry;
    }
    return null;
  }

  function findDraftEntry(zipFile) {
    return (
      findZipEntry(zipFile, function (_p, base) { return base.toLowerCase() === 'ocr-corrected.txt'; }) ||
      findZipEntry(zipFile, function (_p, base) { return base.toLowerCase() === 'ocr-draft.txt'; })
    );
  }

  function pageImageEntry(pageNum) {
    return findZipEntry(zip, function (path, base) {
      var m = base.match(/^page_0*(\d+)\.(png|jpe?g|webp)$/i);
      if (!m || Number(m[1]) !== pageNum) return false;
      return /(?:^|\/)pages\//i.test(path);
    });
  }

  function updatePageLabel() {
    if (!pages.length) return;
    var page = pages[current];
    els.pageLabel.textContent = t('edit.pageOf')
      .replace('__PAGE__', String(page.n))
      .replace('__TOTAL__', String(pages.length)) +
      ' · ' +
      t('edit.checkedOf')
        .replace('__DONE__', String(reviewedCount()))
        .replace('__TOTAL__', String(pages.length));
  }

  function showPage(index) {
    if (!pages.length) return;
    current = Math.max(0, Math.min(index, pages.length - 1));
    var page = pages[current];
    var wrap = els.img.parentElement;
    els.text.value = page.text;
    updatePageLabel();
    els.prev.disabled = current === 0;
    els.next.disabled = current === pages.length - 1;
    els.submit.disabled = false;
    els.noImage.hidden = true;

    var entry = pageImageEntry(page.n);
    if (!entry) {
      if (wrap) wrap.classList.remove('is-loading');
      els.img.classList.remove('is-visible');
      els.img.removeAttribute('src');
      els.noImage.hidden = false;
      return;
    }
    var cacheKey = String(page.n);
    var apply = function (url) {
      if (wrap) wrap.classList.remove('is-loading');
      els.img.src = url;
      els.img.alt = t('edit.scanAlt').replace('__PAGE__', String(page.n));
      els.img.classList.add('is-visible');
      els.img.hidden = false;
      els.noImage.hidden = true;
    };
    if (blobUrls[cacheKey]) {
      apply(blobUrls[cacheKey]);
      return;
    }
    if (wrap) wrap.classList.add('is-loading');
    entry.async('blob').then(function (blob) {
      var url = URL.createObjectURL(blob);
      blobUrls[cacheKey] = url;
      if (pages[current] && pages[current].n === page.n) apply(url);
    }).catch(function () {
      if (!(pages[current] && pages[current].n === page.n)) return;
      if (wrap) wrap.classList.remove('is-loading');
      els.img.classList.remove('is-visible');
      els.img.removeAttribute('src');
      els.noImage.hidden = false;
    });
  }

  function goToPage(index) {
    if (!pages.length) return;
    pages[current].text = els.text.value;
    markReviewed(pages[current].n);
    persistDraft();
    showPage(index);
    saveCloud();
  }

  function applyPlaceholder() {
    document.querySelectorAll('[data-i18n-placeholder]').forEach(function (el) {
      var key = el.getAttribute('data-i18n-placeholder');
      el.setAttribute('placeholder', t(key, el.getAttribute('placeholder')));
    });
  }

  function fail(message) {
    els.stage.innerHTML = '<p class="error">' + message + '</p>';
  }

  function setProgress(frac, message) {
    els.loadMsg.textContent = message;
    els.progress.style.width = Math.round(Math.max(0, Math.min(1, frac)) * 100) + '%';
  }

  function fetchZip(url, onProgress) {
    return fetch(url, { cache: 'no-store' }).then(function (res) {
      if (!res.ok) throw new Error(t('edit.zipHttpFailed').replace('__STATUS__', String(res.status)));
      var total = Number(res.headers.get('content-length') || 0);
      if (!res.body || !res.body.getReader) return res.arrayBuffer();
      var reader = res.body.getReader();
      var chunks = [];
      var received = 0;
      function pump() {
        return reader.read().then(function (result) {
          if (result.done) {
            var out = new Uint8Array(received);
            var offset = 0;
            chunks.forEach(function (c) {
              out.set(c, offset);
              offset += c.length;
            });
            return out.buffer;
          }
          chunks.push(result.value);
          received += result.value.length;
          if (total) onProgress(received / total);
          return pump();
        });
      }
      return pump();
    });
  }

  function allPagesChecked() {
    return pages.length > 0 && pages.every(function (p) { return reviewed[String(p.n)]; });
  }

  function submitCorrected() {
    if (!pages.length) return;
    var name = volunteerName();
    if (name.length < 2) {
      setStatus(t('msg.nameShort'), 'error');
      els.name.focus();
      return;
    }
    if (!config || !config.submitOcrCorrectedUrl) {
      setStatus(t('msg.uploadUrlMissing'), 'error');
      return;
    }
    pages[current].text = els.text.value;
    markReviewed(pages[current].n);
    persistDraft();
    if (!allPagesChecked()) {
      setStatus(
        t('edit.checkAllPages')
          .replace('__DONE__', String(reviewedCount()))
          .replace('__TOTAL__', String(pages.length)),
        'error'
      );
      updatePageLabel();
      return;
    }
    var blob = new Blob([joinPages()], { type: 'text/plain;charset=utf-8' });
    var file = new File([blob], 'ocr-corrected.txt', { type: 'text/plain' });
    var form = new FormData();
    form.append('stage', 'corrected');
    form.append('book_id', bookId);
    form.append('submitted_by', name);
    form.append('last_page', String(pages[current].n));
    form.append('reviewed', JSON.stringify(reviewedList()));
    form.append('file', file, 'ocr-corrected.txt');
    els.submit.disabled = true;
    setStatus(t('msg.uploading'));
    postForm(form)
      .then(function () {
        try { localStorage.removeItem(draftKey()); } catch (e) {}
        dirty = false;
        setStatus(t('msg.uploaded'), 'ok');
      })
      .catch(function (err) {
        setStatus(err.message || t('msg.uploadFailed'), 'error');
      })
      .finally(function () {
        els.submit.disabled = false;
      });
  }

  function bind() {
    els.prev.addEventListener('click', function () {
      if (!pages.length || els.prev.disabled) return;
      goToPage(current - 1);
    });
    els.next.addEventListener('click', function () {
      if (!pages.length || els.next.disabled) return;
      goToPage(current + 1);
    });
    els.text.addEventListener('input', function () {
      if (!pages.length) return;
      pages[current].text = els.text.value;
      scheduleSave();
    });
    els.text.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Enter' || !(ev.ctrlKey || ev.metaKey)) return;
      ev.preventDefault();
      if (!pages.length || els.next.disabled) return;
      goToPage(current + 1);
    });
    els.name.addEventListener('change', function () {
      persistDraft();
      if (volunteerName().length >= 2 && pages.length) saveCloud();
    });
    els.submit.addEventListener('click', submitCorrected);
    window.addEventListener('keydown', function (ev) {
      if (!pages.length) return;
      if (ev.target === els.name) return;
      if (ev.target === els.text && (ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') return;
      if (ev.target === els.text) return;
      if (ev.key === 'ArrowLeft' && !els.prev.disabled) els.prev.click();
      if (ev.key === 'ArrowRight' && !els.next.disabled) els.next.click();
    });
    if (els.translitLang) {
      els.translitLang.addEventListener('change', function () {
        translitCode = els.translitLang.value;
        try { localStorage.setItem(TRANSLIT_KEY, translitCode); } catch (e) {}
        ensureTranslitControl(translitCode);
      });
    }
    window.addEventListener('beforeunload', function (ev) {
      if (!pages.length) return;
      persistDraft();
      if (!dirty) return;
      ev.preventDefault();
      ev.returnValue = '';
    });
  }

  function readLocalDraft() {
    try {
      var raw = localStorage.getItem(draftKey());
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return null;
      return parsed;
    } catch (e) {
      return null;
    }
  }

  function restoreName(local, cloud) {
    var stored = '';
    try { stored = localStorage.getItem(NAME_KEY) || ''; } catch (e) {}
    var name = volunteerName() || (local && local.name) || (cloud && cloud.submitted_by) || stored;
    if (name) els.name.value = name;
  }

  applyPlaceholder();
  bind();

  if (!/^[0-9a-f-]{36}$/i.test(bookId)) {
    fail(t('edit.missingBook'));
    return;
  }

  Promise.all([
    fetch(catalogUrl('config.json'), { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error(t('msg.configMissing'));
      return r.json();
    }),
    fetch(catalogUrl('manifest.json'), { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error(t('msg.manifestMissing'));
      return r.json();
    })
  ])
    .then(function (results) {
      config = results[0];
      var manifest = results[1];
      book = (manifest.books || []).find(function (b) { return b.id === bookId; });
      if (!book) throw new Error(t('edit.bookNotFound'));
      if (!book.edit_online) throw new Error(t('edit.notEnabled'));
      els.title.textContent = (book.title || '').replace(/^[A-Z]{3,7}\d{2,4}\s+/, '') || book.title;
      setProgress(0.02, t('edit.loadingPackage'));
      setupTransliteration();
      return fetchZip(book.download_url, function (frac) {
        setProgress(0.05 + frac * 0.7, t('edit.downloading').replace('__PCT__', String(Math.round(frac * 100))));
      });
    })
    .then(function (buf) {
      setProgress(0.8, t('edit.unpacking'));
      return JSZip.loadAsync(buf);
    })
    .then(function (loaded) {
      zip = loaded;
      var draft = findDraftEntry(zip);
      if (!draft) throw new Error(t('edit.noDraft'));
      return draft.async('string');
    })
    .then(function (text) {
      pages = parsePages(text);
      setProgress(0.92, t('edit.restoringProgress'));
      var local = readLocalDraft();
      return fetchProgress().then(function (cloud) {
        return { local: local, cloud: cloud };
      });
    })
    .then(function (saved) {
      var local = saved.local;
      var cloud = saved.cloud;
      var cloudAt = cloud && cloud.updated_at ? Date.parse(cloud.updated_at) : 0;
      if (cloudAt && isNaN(cloudAt)) cloudAt = 0;
      var localAt = local && local.at ? Number(local.at) : 0;
      var restored = false;
      var startPage = 1;

      var cloudOk = !!(cloud && cloud.text && savedMatchesPackage(cloud));
      var localOk = !!(local && local.pages && savedMatchesPackage(local));
      if (cloudOk) {
        restored = applyParsedPages(parsePages(cloud.text)) || restored;
        applyReviewed(cloud.reviewed);
        if (cloud.last_page) startPage = Number(cloud.last_page) || startPage;
      }
      if (localOk && (!cloudOk || localAt >= cloudAt)) {
        restored = applyPageMap(local.pages) || restored;
        if (local.lastPage) startPage = Number(local.lastPage) || startPage;
      }
      if (localOk && local.reviewed) applyReviewed(local.reviewed);

      restoreName(local, cloud);
      els.stage.hidden = true;
      els.workspace.classList.add('is-open');
      showPage(pageIndexForNumber(startPage));
      persistDraft();
      if (restored) {
        setStatus(
          t('edit.progressRestored').replace('__PAGE__', String(pages[current] ? pages[current].n : startPage)),
          'ok'
        );
      } else {
        setStatus(t('edit.ready'));
      }
    })
    .catch(function (err) {
      fail(err.message || t('edit.loadFailed'));
    });
})();
