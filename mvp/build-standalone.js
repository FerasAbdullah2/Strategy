'use strict';
/* Assembles a single self-contained HTML file (styles + in-browser backend +
   the unchanged app) for the hosted demo / Artifact. */
const fs = require('fs');
const path = require('path');

const pub = path.join(__dirname, 'public');
const css = fs.readFileSync(path.join(pub, 'styles.css'), 'utf8');
const backend = fs.readFileSync(path.join(__dirname, 'src', 'browser-backend.js'), 'utf8');
const app = fs.readFileSync(path.join(pub, 'app.js'), 'utf8');

// Body-content only (Artifact wraps it in <!doctype><head><body>).
const out = `<style>\n${css}\n</style>
<div id="root"><div class="spinner"></div></div>
<script>\n${backend}\n</script>
<script>\n${app}\n</script>\n`;

fs.writeFileSync(path.join(pub, 'standalone.html'), out);
console.log('standalone.html written:', (out.length / 1024).toFixed(1) + ' KB');
