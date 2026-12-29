/**
 * Local phonetic typing for the volunteer OCR editor (Hindi, Gujarati, Marathi).
 * Rule matching follows Wikimedia jquery.ime (MIT OR GPL-2.0).
 */
(function (root) {
  'use strict';

  var compiled = {};
  var BOUNDARY = /[\s.,;:!?।॥,'"”)\]\}]/;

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
    return state.text;
  }

  function isLatinChunk(s) {
    return /^[\x20-\x7e]+$/.test(s);
  }

  function attach(textarea, getLang) {
    var context = '';
    var usingBeforeInput = false;

    function methodNow() {
      var lang = getLang ? getLang() : '';
      return lang ? compile(lang) : null;
    }

    function replaceAtCaret(el, consume, insert) {
      var start = el.selectionStart;
      var end = el.selectionEnd;
      var from = Math.max(0, start - consume);
      el.value = el.value.slice(0, from) + insert + el.value.slice(end);
      var caret = from + insert.length;
      el.setSelectionRange(caret, caret);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }

    function handleInsert(el, data) {
      var method = methodNow();
      if (!method || !data) return false;
      if (!isLatinChunk(data)) {
        context = '';
        return false;
      }
      var start = el.selectionStart;
      var text = el.value;
      var before = text.slice(0, start);
      var after = text.slice(el.selectionEnd);
      var i, c, input, result, output, consume;
      var buf = before;
      for (i = 0; i < data.length; i++) {
        c = data.charAt(i);
        consume = Math.min(method.maxKeyLength, buf.length);
        input = buf.slice(buf.length - consume);
        result = transliterate(method, input + c, context);
        output = dropViramaAtBoundary(result.output, c);
        buf = buf.slice(0, buf.length - input.length) + output;
        context = (context + c).slice(-method.contextLength);
      }
      el.value = buf + after;
      el.setSelectionRange(buf.length, buf.length);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }

    textarea.addEventListener('beforeinput', function (e) {
      usingBeforeInput = true;
      if (e.isComposing) return;
      if (e.inputType === 'deleteContentBackward' || e.inputType === 'deleteContentForward') {
        context = '';
        return;
      }
      if (e.inputType !== 'insertText' && e.inputType !== 'insertFromPaste' && e.inputType !== 'insertFromDrop') {
        return;
      }
      if (!e.data) return;
      if (!handleInsert(textarea, e.data)) return;
      e.preventDefault();
    });

    textarea.addEventListener('keypress', function (e) {
      if (usingBeforeInput) return;
      if (e.ctrlKey || e.metaKey || e.altKey) {
        context = '';
        return;
      }
      if (e.which < 32 && e.which !== 13) return;
      var method = methodNow();
      if (!method) return;
      var c = String.fromCharCode(e.which);
      if (!c || !isLatinChunk(c)) return;
      var input = (function () {
        var start = textarea.selectionStart;
        return textarea.value.slice(Math.max(0, start - method.maxKeyLength), start);
      })();
      var result = transliterate(method, input + c, context);
      var output = dropViramaAtBoundary(result.output, c);
      context = (context + c).slice(-method.contextLength);
      if (result.noop && output === input + c) return;
      e.preventDefault();
      replaceAtCaret(textarea, input.length, output);
    });

    textarea.addEventListener('keydown', function (e) {
      if (e.key === 'Backspace' || e.key === 'Delete' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        context = '';
      }
    });

    textarea.addEventListener('blur', function () {
      context = '';
    });
  }

  root.AWGP_IME = {
    attach: attach,
    transliterateText: transliterateText,
    has: function (lang) { return !!rulesFor(lang); }
  };
})(typeof window !== 'undefined' ? window : globalThis);
