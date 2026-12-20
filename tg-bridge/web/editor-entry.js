// Браузерный бандл редактора CodeMirror 6 → window.OCEditor (собирается esbuild в public/vendor/editor.js)
import { EditorView, keymap, lineNumbers, highlightActiveLineGutter, highlightSpecialChars, drawSelection, dropCursor, rectangularSelection, crosshairCursor, highlightActiveLine } from '@codemirror/view';
import { EditorState, Compartment } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap, indentWithTab, undo, redo } from '@codemirror/commands';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { bracketMatching, foldGutter, foldKeymap, indentOnInput, syntaxHighlighting, HighlightStyle, StreamLanguage } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';

import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { json } from '@codemirror/lang-json';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { html } from '@codemirror/lang-html';
import { xml } from '@codemirror/lang-xml';
import { css } from '@codemirror/lang-css';
import { sql } from '@codemirror/lang-sql';
import { yaml } from '@codemirror/lang-yaml';
import { cpp } from '@codemirror/lang-cpp';
import { java } from '@codemirror/lang-java';
import { php } from '@codemirror/lang-php';
import { rust } from '@codemirror/lang-rust';
import { go } from '@codemirror/lang-go';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { powerShell } from '@codemirror/legacy-modes/mode/powershell';
import { properties } from '@codemirror/legacy-modes/mode/properties';
import { toml } from '@codemirror/legacy-modes/mode/toml';
import { dockerFile } from '@codemirror/legacy-modes/mode/dockerfile';
import { lua } from '@codemirror/legacy-modes/mode/lua';

// Простой режим подсветки для BAT/CMD (в legacy-modes его нет)
const batchKeywords = /^@?(?:echo|set|setlocal|endlocal|if|else|for|in|do|call|goto|exit|rem|title|cd|chdir|pushd|popd|start|copy|xcopy|move|del|erase|mkdir|md|rmdir|rd|type|find|findstr|shift|pause|not|exist|defined|equ|neq|lss|leq|gtr|geq|color|cls|dir|ren|rename|attrib|where|timeout|choice)$/i;
const batchMode = {
  name: 'batch',
  startState() {
    return {};
  },
  token(stream) {
    if (stream.eatSpace()) return null;
    if (stream.match(/^::.*/)) {
      stream.skipToEnd();
      return 'comment';
    }
    if (/^rem(?:\s|$)/i.test(stream.string.slice(stream.pos)) && stream.match(/^rem\b.*/i)) {
      stream.skipToEnd();
      return 'comment';
    }
    if (stream.peek() === '"') {
      stream.next();
      while (!stream.eol()) {
        const ch = stream.next();
        if (ch === '"') break;
      }
      return 'string';
    }
    if (stream.match(/^%[^%\s]+%/) || stream.match(/^![^!\s]+!/)) return 'variableName';
    if (stream.match(/^[&|<>^]+/)) return 'operator';
    if (stream.match(/^(?:[A-Za-z]:\\|\\)[^\s"]*/)) return 'string';
    const word = stream.match(/^[A-Za-z_@][A-Za-z0-9_@-]*/);
    if (word) return batchKeywords.test(word[0]) ? 'keyword' : null;
    if (stream.match(/^\d+(?:\.\d+)?/)) return 'number';
    stream.next();
    return null;
  },
};

const theme = EditorView.theme(
  {
    '&': {
      color: '#EDEDEF',
      backgroundColor: '#0C0C0E',
      height: '100%',
      fontSize: '14px',
    },
    '.cm-scroller': {
      fontFamily: '"JetBrains Mono", "Geist Mono", "SF Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
      lineHeight: '1.6',
      overflow: 'auto',
      WebkitOverflowScrolling: 'touch',
    },
    '.cm-content': {
      caretColor: '#FAB283',
      padding: '12px 0 48px 0',
    },
    '.cm-line': { padding: '0 12px 0 7px' },
    '.cm-gutters': {
      backgroundColor: '#0C0C0E',
      color: '#55555B',
      border: 'none',
      paddingRight: '4px',
    },
    '.cm-lineNumbers .cm-gutterElement': { padding: '0 6px 0 10px', minWidth: '30px' },
    '.cm-activeLine': { backgroundColor: 'rgba(250,178,131,0.045)' },
    '.cm-activeLineGutter': { backgroundColor: 'rgba(250,178,131,0.07)', color: '#C9A58F' },
    '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, .cm-content ::selection': {
      backgroundColor: 'rgba(250,178,131,0.22) !important',
    },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: '#FAB283', borderLeftWidth: '2px' },
    '&.cm-focused': { outline: 'none' },
    '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': {
      backgroundColor: 'rgba(62,207,142,0.18)',
      outline: '1px solid rgba(62,207,142,0.45)',
    },
    '.cm-foldGutter span': { color: '#6B6B72', padding: '0 2px' },
    '.cm-tooltip': { backgroundColor: '#17171A', border: '1px solid rgba(255,255,255,0.1)', color: '#EDEDEF', borderRadius: '9px', boxShadow: '0 14px 40px rgba(0,0,0,0.5)' },
    '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: 'rgba(250,178,131,0.16)', color: '#fff' },
    '.cm-panels': { backgroundColor: '#111113', color: '#EDEDEF' },
    '.cm-panels.cm-panels-bottom': { borderTop: '1px solid rgba(255,255,255,0.07)' },
    '.cm-textfield': { backgroundColor: '#0A0A0B', color: '#EDEDEF', border: '1px solid rgba(255,255,255,0.1)', borderRadius: '7px' },
    '.cm-button': { backgroundImage: 'none', backgroundColor: '#1E1E21', color: '#EDEDEF', border: '1px solid rgba(255,255,255,0.1)', borderRadius: '7px' },
    '.cm-searchMatch': { backgroundColor: 'rgba(250,178,131,0.22)' },
    '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'rgba(250,178,131,0.4)' },
  },
  { dark: true }
);

const highlightStyle = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.operatorKeyword, t.moduleKeyword, t.definitionKeyword], color: '#D9A9F5' },
  { tag: [t.string, t.special(t.string), t.regexp, t.character], color: '#A9DFB8' },
  { tag: [t.number, t.bool, t.null, t.atom], color: '#F5A97F' },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: '#6E6E76', fontStyle: 'italic' },
  { tag: [t.variableName, t.propertyName, t.attributeName], color: '#8AB8FF' },
  { tag: [t.definition(t.variableName), t.definition(t.propertyName)], color: '#8FD8F0' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.labelName], color: '#8AB8FF' },
  { tag: [t.typeName, t.className, t.namespace, t.definition(t.typeName)], color: '#F2CD8A' },
  { tag: [t.operator, t.punctuation, t.separator, t.bracket], color: '#9ADCF5' },
  { tag: [t.tagName], color: '#F58D95' },
  { tag: [t.attributeValue], color: '#C8E6A0' },
  { tag: [t.meta, t.annotation, t.processingInstruction], color: '#B0B0B8' },
  { tag: [t.heading], color: '#8AB8FF', fontWeight: '700' },
  { tag: [t.emphasis], fontStyle: 'italic' },
  { tag: [t.strong], fontWeight: '700' },
  { tag: [t.link, t.url], color: '#9ADCF5', textDecoration: 'underline' },
  { tag: [t.quote], color: '#9A9AA2', fontStyle: 'italic' },
  { tag: [t.invalid], color: '#FF5D6C' },
]);

function getLanguage(filename) {
  const base = String(filename || '').split(/[\\/]/).pop().toLowerCase();
  const parts = base.split('.');
  const ext = parts.length > 1 ? parts.pop() : '';
  if (base === 'dockerfile' || base.startsWith('dockerfile.')) return StreamLanguage.define(dockerFile);
  if (base === '.env' || base.startsWith('.env.') || base === '.gitignore' || base === '.npmrc' || base === '.editorconfig') {
    return StreamLanguage.define(properties);
  }
  switch (ext) {
    case 'md':
    case 'markdown':
    case 'mdx':
      return markdown({ base: markdownLanguage });
    case 'json':
    case 'jsonc':
    case 'json5':
      return json();
    case 'js':
    case 'mjs':
    case 'cjs':
      return javascript();
    case 'jsx':
      return javascript({ jsx: true });
    case 'ts':
    case 'mts':
    case 'cts':
      return javascript({ typescript: true });
    case 'tsx':
      return javascript({ typescript: true, jsx: true });
    case 'py':
    case 'pyw':
      return python();
    case 'html':
    case 'htm':
    case 'vue':
    case 'svelte':
    case 'ejs':
    case 'hbs':
      return html();
    case 'xml':
    case 'svg':
    case 'xaml':
    case 'xsd':
    case 'xsl':
    case 'csproj':
    case 'plist':
      return xml();
    case 'css':
    case 'scss':
    case 'less':
      return css();
    case 'sql':
      return sql();
    case 'yaml':
    case 'yml':
      return yaml();
    case 'c':
    case 'h':
    case 'cpp':
    case 'cc':
    case 'cxx':
    case 'hpp':
    case 'hh':
    case 'hxx':
    case 'cs':
    case 'ino':
      return cpp();
    case 'java':
    case 'kt':
    case 'kts':
    case 'gradle':
    case 'groovy':
      return java();
    case 'php':
      return php();
    case 'rs':
      return rust();
    case 'go':
      return go();
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'fish':
    case 'bashrc':
    case 'zshrc':
    case 'profile':
      return StreamLanguage.define(shell);
    case 'ps1':
    case 'psm1':
    case 'psd1':
      return StreamLanguage.define(powerShell);
    case 'bat':
    case 'cmd':
      return StreamLanguage.define(batchMode);
    case 'ini':
    case 'cfg':
    case 'conf':
    case 'properties':
    case 'env':
    case 'gitconfig':
    case 'editorconfig':
    case 'gitignore':
    case 'npmrc':
      return StreamLanguage.define(properties);
    case 'toml':
      return StreamLanguage.define(toml);
    case 'lua':
      return StreamLanguage.define(lua);
    case 'dockerfile':
      return StreamLanguage.define(dockerFile);
    default:
      return [];
  }
}

export function create(parent, opts = {}) {
  const langComp = new Compartment();
  const onChange = typeof opts.onChange === 'function' ? opts.onChange : null;
  const updateListener = EditorView.updateListener.of((update) => {
    if (update.docChanged && onChange) onChange();
  });
  const state = EditorState.create({
    doc: opts.doc || '',
    extensions: [
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      history(),
      foldGutter({ openText: '▾', closedText: '▸' }),
      drawSelection(),
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      EditorState.tabSize.of(2),
      indentOnInput(),
      bracketMatching(),
      closeBrackets(),
      autocompletion({ activateOnTyping: true }),
      highlightActiveLine(),
      highlightSelectionMatches(),
      EditorView.lineWrapping,
      syntaxHighlighting(highlightStyle),
      theme,
      langComp.of(getLanguage(opts.filename || '')),
      keymap.of([
        ...closeBracketsKeymap,
        ...defaultKeymap,
        ...searchKeymap,
        ...historyKeymap,
        ...foldKeymap,
        ...completionKeymap,
        indentWithTab,
      ]),
      updateListener,
      EditorView.contentAttributes.of({
        'aria-label': 'Редактор кода',
        autocapitalize: 'off',
        autocorrect: 'off',
        autocomplete: 'off',
        spellcheck: 'false',
      }),
    ],
  });
  const view = new EditorView({ state, parent });

  function focus() {
    view.focus();
  }
  function insertText(text, cursorDelta) {
    const sel = view.state.selection.main;
    const from = sel.from;
    const to = sel.to;
    const delta = typeof cursorDelta === 'number' ? cursorDelta : text.length;
    view.dispatch({
      changes: { from, to, insert: text },
      selection: { anchor: from + Math.max(0, Math.min(text.length, delta)) },
      scrollIntoView: true,
      userEvent: 'input',
    });
    focus();
  }
  function wrapSelection(open, close) {
    const sel = view.state.selection.main;
    const from = sel.from;
    const to = sel.to;
    const selected = view.state.sliceDoc(from, to);
    view.dispatch({
      changes: { from, to, insert: open + selected + close },
      selection: selected.length
        ? { anchor: from + open.length, head: from + open.length + selected.length }
        : { anchor: from + open.length },
      scrollIntoView: true,
      userEvent: 'input',
    });
    focus();
  }

  return {
    view,
    getValue: () => view.state.doc.toString(),
    setValue(value) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: String(value ?? '') } });
    },
    setLanguage(filename) {
      view.dispatch({ effects: langComp.reconfigure(getLanguage(filename)) });
    },
    insertText,
    wrapSelection,
    focus,
    blur() {
      view.contentDOM.blur();
    },
    undo() {
      undo(view);
      focus();
    },
    redo() {
      redo(view);
      focus();
    },
    destroy() {
      view.destroy();
    },
  };
}

window.OCEditor = { create };
