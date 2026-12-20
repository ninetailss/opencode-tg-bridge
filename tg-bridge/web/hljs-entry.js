// Браузерный бандл highlight.js → window.OCHljs (собирается esbuild в public/vendor/highlight.js)
import hljs from 'highlight.js/lib/core';
import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import python from 'highlight.js/lib/languages/python';
import json from 'highlight.js/lib/languages/json';
import bash from 'highlight.js/lib/languages/bash';
import powershell from 'highlight.js/lib/languages/powershell';
import dos from 'highlight.js/lib/languages/dos';
import xml from 'highlight.js/lib/languages/xml';
import css from 'highlight.js/lib/languages/css';
import markdown from 'highlight.js/lib/languages/markdown';
import sql from 'highlight.js/lib/languages/sql';
import yaml from 'highlight.js/lib/languages/yaml';
import cpp from 'highlight.js/lib/languages/cpp';
import c from 'highlight.js/lib/languages/c';
import csharp from 'highlight.js/lib/languages/csharp';
import java from 'highlight.js/lib/languages/java';
import go from 'highlight.js/lib/languages/go';
import rust from 'highlight.js/lib/languages/rust';
import ini from 'highlight.js/lib/languages/ini';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import diff from 'highlight.js/lib/languages/diff';
import plaintext from 'highlight.js/lib/languages/plaintext';

const languages = { javascript, typescript, python, json, bash, powershell, dos, xml, css, markdown, sql, yaml, cpp, c, csharp, java, go, rust, ini, dockerfile, diff, plaintext };
for (const [name, lang] of Object.entries(languages)) hljs.registerLanguage(name, lang);
hljs.registerAliases(['js', 'jsx', 'mjs', 'cjs'], { languageName: 'javascript' });
hljs.registerAliases(['ts', 'tsx'], { languageName: 'typescript' });
hljs.registerAliases(['py'], { languageName: 'python' });
hljs.registerAliases(['sh', 'shell', 'zsh'], { languageName: 'bash' });
hljs.registerAliases(['ps1', 'ps'], { languageName: 'powershell' });
hljs.registerAliases(['bat', 'cmd'], { languageName: 'dos' });
hljs.registerAliases(['html', 'svg', 'xhtml'], { languageName: 'xml' });
hljs.registerAliases(['md'], { languageName: 'markdown' });
hljs.registerAliases(['yml'], { languageName: 'yaml' });
hljs.registerAliases(['h', 'hpp', 'cc', 'cxx'], { languageName: 'cpp' });
hljs.registerAliases(['cs'], { languageName: 'csharp' });
hljs.registerAliases(['env', 'properties', 'conf', 'cfg'], { languageName: 'ini' });
hljs.registerAliases(['txt', 'text', 'log'], { languageName: 'plaintext' });

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

window.OCHljs = {
  escapeHtml,
  highlight(code, lang) {
    try {
      const l = lang && hljs.getLanguage(lang) ? lang : null;
      if (!l) return escapeHtml(code);
      return hljs.highlight(code, { language: l, ignoreIllegals: true }).value;
    } catch {
      return escapeHtml(code);
    }
  },
  highlightAuto(code) {
    try {
      return hljs.highlightAuto(code, ['javascript', 'typescript', 'python', 'json', 'bash', 'xml', 'css', 'sql', 'yaml', 'cpp', 'java', 'go', 'rust']).value;
    } catch {
      return escapeHtml(code);
    }
  },
};
