/**
 * Local phonetic typing + word suggestions for the volunteer OCR editor.
 * Rule matching follows Wikimedia jquery.ime (MIT OR GPL-2.0).
 */
(function (root) {
  'use strict';

  var compiled = {};
  var BOUNDARY = /[\s.,;:!?।॥,'"”)\]\}]/;
  var cache = {};

  function rulesFor(lang) {
    var pack = root.AWGP_IME_RULES || {};
    return pack[lang] || null;
  }

  function compile(lang) {
    if (compiled[lang]) return compiled[lang];
    var raw = rulesFor(lang);
    if (!raw) return null;
    compiled[lang] = {
      maxKeyLength: raw.maxKeyLength || 1,
      contextLength: raw.contextLength || 0,
      rules: (raw.patterns || []).map(function (rule) {
        return {
          input: new RegExp(rule[0] + '$'),
          context: rule.length === 3 ? new RegExp(rule[1] + '$') : null,
          replacement: rule[rule.length - 1]
        };
      })
    };
    return compiled[lang];
  }

  function transliterate(method, input, context) {
    var i, rule;
    for (i = 0; i < method.rules.length; i++) {
      rule = method.rules[i];
      if (!rule.input.test(input)) continue;
      if (rule.context && !rule.context.test(context)) continue;
      return { noop: false, output: input.replace(rule.input, rule.replacement) };
    }
    return { noop: true, output: input };
  }

  function dropViramaAtBoundary(output, typed) {
    if (!BOUNDARY.test(typed)) return output;
    return output.replace(/([्્])(?=[\s.,;:!?।॥,'"”)\]\}]|$)/g, '');
  }

  function applyChar(state, method, c) {
    var input = state.text.slice(-method.maxKeyLength);
    var result = transliterate(method, input + c, state.context);
    var output = dropViramaAtBoundary(result.output, c);
    state.text = state.text.slice(0, state.text.length - input.length) + output;
    state.context = (state.context + c).slice(-method.contextLength);
    return state.text;
  }

  function transliterateText(text, lang) {
    var method = compile(lang);
    if (!method) return text;
    var state = { text: '', context: '' };
    var i;
    for (i = 0; i < text.length; i++) applyChar(state, method, text.charAt(i));
    return state.text.replace(/[्્]$/, '');
  }

  function unique(list) {
    var seen = {};
    var out = [];
    var i, w;
    for (i = 0; i < list.length; i++) {
      w = list[i];
      if (!w || seen[w]) continue;
      seen[w] = true;
      out.push(w);
    }
    return out;
  }

  function isLatinChunk(s) {
    return /^[\x20-\x7e]+$/.test(s);
  }

  function attach(textarea, opts) {
    opts = opts || {};
    var getLang = typeof opts === 'function' ? opts : opts.getLang;
    var getSuggestEl = opts.getSuggestEl;
    var fetchCandidates = opts.fetchCandidates;
    var composing = '';
    var composeStart = -1;
    var candidates = [];
    var selected = 0;
    var fetchTimer = 0;
    var fetchGen = 0;
    var swallowUntil = 0;

    function langNow() {
      return getLang ? getLang() : '';
    }

    function suggestEl() {
      return getSuggestEl ? getSuggestEl() : null;
    }

    function setValue(el, value, caret) {
      el.value = value;
      el.setSelectionRange(caret, caret);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }

    function hideSuggest() {
      var box = suggestEl();
      if (!box) return;
      box.hidden = true;
      box.innerHTML = '';
    }

    function renderSuggest() {
      var box = suggestEl();
      if (!box) return;
      if (!composing) {
        hideSuggest();
        return;
      }
      box.hidden = false;
      box.innerHTML = '';
      var typed = document.createElement('span');
      typed.className = 'translit-typed';
      typed.textContent = composing;
      box.appendChild(typed);
      var i, btn;
      for (i = 0; i < candidates.length; i++) {
        btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = (i + 1) + '  ' + candidates[i];
        if (i === selected) btn.setAttribute('aria-selected', 'true');
        btn.setAttribute('data-i', String(i));
        btn.addEventListener('mousedown', function (ev) {
          ev.preventDefault();
          commit(Number(ev.currentTarget.getAttribute('data-i')));
        });
        box.appendChild(btn);
      }
    }

    function localCandidate(word, lang) {
      var local = transliterateText(word, lang);
      return local && local !== word ? local : '';
    }

    function scheduleFetch() {
      var lang = langNow();
      var word = composing;
      var local = localCandidate(word, lang);
      var cached = cache[lang + ':' + word.toLowerCase()];
      candidates = unique((cached || []).concat(local ? [local] : []));
      selected = 0;
      renderSuggest();
      clearTimeout(fetchTimer);
      if (!fetchCandidates || !word || cached) return;
      var gen = ++fetchGen;
      fetchTimer = setTimeout(function () {
        fetchCandidates(word, lang).then(function (list) {
          if (gen !== fetchGen || composing !== word) return;
          var merged = unique((list || []).concat(local ? [local] : []));
          cache[lang + ':' + word.toLowerCase()] = merged;
          candidates = merged;
          if (selected >= candidates.length) selected = 0;
          renderSuggest();
        }).catch(function () {});
      }, 140);
    }

    function startCompose(el) {
      composeStart = el.selectionStart;
      composing = '';
      candidates = [];
      selected = 0;
    }

    function writeCompose(el) {
      var after = el.value.slice(el.selectionEnd);
      var before = el.value.slice(0, composeStart);
      setValue(el, before + composing + after, composeStart + composing.length);
    }

    function cancelCompose() {
      composing = '';
      composeStart = -1;
      candidates = [];
      selected = 0;
      fetchGen += 1;
      hideSuggest();
    }

    function swallowNext() {
      swallowUntil = Date.now() + 80;
    }

    function commit(index, suffix) {
      var el = textarea;
      if (!composing) return;
      swallowNext();
      var pick = candidates[index];
      if (pick == null) pick = candidates[0];
      if (pick == null) pick = localCandidate(composing, langNow()) || composing;
      var after = el.value.slice(el.selectionEnd);
      var before = el.value.slice(0, composeStart);
      var insert = pick + (suffix == null ? '' : suffix);
      composing = '';
      composeStart = -1;
      candidates = [];
      selected = 0;
      fetchGen += 1;
      hideSuggest();
      setValue(el, before + insert + after, before.length + insert.length);
    }

    function handleInsert(el, data) {
      if (Date.now() < swallowUntil) return true;
      var lang = langNow();
      if (!lang || !compile(lang) || !data) {
        cancelCompose();
        return false;
      }
      if (data.length > 1 && /\s/.test(data)) {
        cancelCompose();
        if (!isLatinChunk(data)) return false;
        var converted = data.replace(/[A-Za-z']+/g, function (w) {
          return localCandidate(w, lang) || w;
        });
        var start = el.selectionStart;
        var next = el.value.slice(0, start) + converted + el.value.slice(el.selectionEnd);
        setValue(el, next, start + converted.length);
        return true;
      }
      if (data.length === 1 && BOUNDARY.test(data)) {
        if (composing) {
          commit(selected, data);
          return true;
        }
        return false;
      }
      if (!/^[A-Za-z']+$/.test(data)) {
        if (composing) commit(selected, '');
        return false;
      }
      if (!composing) startCompose(el);
      composing += data;
      if (composing.length > 40) composing = composing.slice(0, 40);
      writeCompose(el);
      scheduleFetch();
      return true;
    }

    textarea.addEventListener('beforeinput', function (e) {
      if (e.isComposing) return;
      if (e.inputType === 'deleteContentBackward') {
        if (!composing) return;
        e.preventDefault();
        composing = composing.slice(0, -1);
        if (!composing) {
          writeCompose(textarea);
          cancelCompose();
          return;
        }
        writeCompose(textarea);
        scheduleFetch();
        return;
      }
      if (e.inputType === 'deleteContentForward') {
        cancelCompose();
        return;
      }
      if (e.inputType !== 'insertText' && e.inputType !== 'insertFromPaste' && e.inputType !== 'insertFromDrop') {
        return;
      }
      if (!e.data) return;
      if (!handleInsert(textarea, e.data)) return;
      e.preventDefault();
    });

    textarea.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') return;
      if (!composing) {
        if (e.key === 'Backspace' || e.key === 'Delete' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          cancelCompose();
        }
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelCompose();
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (candidates.length) selected = (selected + 1) % candidates.length;
        renderSuggest();
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (candidates.length) selected = (selected - 1 + candidates.length) % candidates.length;
        renderSuggest();
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        commit(selected, ' ');
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        commit(selected, '\n');
        return;
      }
      if (e.key >= '1' && e.key <= '9' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        var n = Number(e.key) - 1;
        if (n < candidates.length) {
          e.preventDefault();
          commit(n, ' ');
        }
      }
    });

    textarea.addEventListener('blur', function () {
      if (composing) commit(selected, '');
    });

    textarea.addEventListener('click', function () {
      if (!composing) return;
      if (textarea.selectionStart < composeStart || textarea.selectionStart > composeStart + composing.length) {
        cancelCompose();
      }
    });

    textarea.addEventListener('awgp-ime-reset', function () {
      cancelCompose();
    });
  }

  root.AWGP_IME = {
    attach: attach,
    transliterateText: transliterateText,
    has: function (lang) { return !!rulesFor(lang); }
  };
})(typeof window !== 'undefined' ? window : globalThis);
