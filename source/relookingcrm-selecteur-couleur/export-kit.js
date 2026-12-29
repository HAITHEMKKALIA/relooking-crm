/* Kit d'export partagé du Relooking CRM.
   Génère de vrais fichiers PDF (multi-pages, logo Relooking redessiné en vecteurs) et Excel
   (classeur HTML ouvert nativement par Excel) avec en-tête structuré : titre, période, utilisateur.
   Aucune dépendance externe. API : window.RelookingExport. */
(function () {
  'use strict';
  if (window.RelookingExport) return;

  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad2 = v => String(v).padStart(2, '0');
  const frD = iso => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || ''); return m ? m[3] + '/' + m[2] + '/' + m[1] : String(iso || ''); };
  const isoDay = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Tunis', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const nowFR = () => new Intl.DateTimeFormat('fr-FR', { timeZone: 'Africa/Tunis', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date());
  const currentUser = () => { const u = window.RELOOKING_USER; return (u && (u.displayName || u.login)) || ''; };

  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 5000);
  }

  /* ---------- Moteur PDF (aucune dépendance) ---------- */
  const PC = { crim: '0.41 0.07 0.16', dark: '0.06 0.10 0.13', pink: '1 0.43 0.69', ink: '0.12 0.16 0.18', mu: '0.42 0.46 0.49', line: '0.78 0.80 0.82', row: '0.95 0.96 0.96', head: '0.86 0.90 0.92' };
  const pEnc = s => String(s == null ? '' : s).replace(/[\u2018\u2019\u2032]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/\u2026/g, '...').replace(/\u20ac/g, 'EUR').replace(/[\u00ab\u00bb]/g, '"').replace(/[\u00a0\u202f\u2009\u2007]/g, ' ').replace(/[^\x20-\xFF]/g, '?').replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const pW = (s, z, b) => String(s == null ? '' : s).split('').reduce((a, c) => a + (/[0-9]/.test(c) ? 0.556 : /[ ,.'’]/.test(c) ? 0.278 : /[A-ZÀ-Þ]/.test(c) ? 0.68 : /[iljI;:!|]/.test(c) ? 0.26 : 0.53), 0) * z * (b ? 1.06 : 1);
  const clipT = (s, max, z, b) => { s = String(s == null ? '' : s); if (pW(s, z, b) <= max) return s; let o = ''; for (const ch of s) { if (pW(o + ch + '..', z, b) > max) break; o += ch; } return o + '..'; };
  const wrapT = (t, n) => { const w = String(t).split(/\s+/), out = []; let cur = ''; for (const x of w) { if ((cur + ' ' + x).trim().length > n) { if (cur) out.push(cur); cur = x; } else cur = (cur ? cur + ' ' : '') + x; } if (cur) out.push(cur); return out; };

  function pdfAssemble(pages) {
    const n = pages.length, f1 = 3 + 2 * n, f2 = 4 + 2 * n, ob = [];
    ob[1] = '<< /Type /Catalog /Pages 2 0 R >>';
    ob[2] = '<< /Type /Pages /Kids [' + Array.from({ length: n }, (_, i) => (3 + 2 * i) + ' 0 R').join(' ') + '] /Count ' + n + ' >>';
    for (let i = 0; i < n; i++) { ob[3 + 2 * i] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ' + f1 + ' 0 R /F2 ' + f2 + ' 0 R >> >> /Contents ' + (4 + 2 * i) + ' 0 R >>'; ob[4 + 2 * i] = '<< /Length ' + pages[i].length + ' >>\nstream\n' + pages[i] + '\nendstream'; }
    ob[f1] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
    ob[f2] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
    let out = '%PDF-1.4\n'; const off = [];
    for (let i = 1; i <= f2; i++) { off[i] = out.length; out += i + ' 0 obj\n' + ob[i] + '\nendobj\n'; }
    const xr = out.length; out += 'xref\n0 ' + (f2 + 1) + '\n0000000000 65535 f \n';
    for (let i = 1; i <= f2; i++) out += String(off[i]).padStart(10, '0') + ' 00000 n \n';
    out += 'trailer\n<< /Size ' + (f2 + 1) + ' /Root 1 0 R >>\nstartxref\n' + xr + '\n%%EOF';
    const u = new Uint8Array(out.length); for (let i = 0; i < out.length; i++) u[i] = out.charCodeAt(i) & 255;
    return new Blob([u], { type: 'application/pdf' });
  }

  function buildPdf(meta) {
    const PW = 595, PH = 842, ML = 36, MR = 36, MB = 54, MT = 722, RW = PW - ML - MR;
    const pages = []; let ops = [], y = MT, open = false, no = 0;
    const put = s => ops.push(s), N = v => Math.round(v * 10) / 10;
    const fill = (c, x, yy, w, h) => put(c + ' rg ' + N(x) + ' ' + N(yy) + ' ' + N(w) + ' ' + N(h) + ' re f');
    const seg = (c, x1, y1, x2, y2, w) => put(c + ' RG ' + (w || 0.4) + ' w ' + N(x1) + ' ' + N(y1) + ' m ' + N(x2) + ' ' + N(y2) + ' l S');
    const txt = (x, yy, s, f, z, c) => put('BT /F' + (f || 1) + ' ' + (z || 9) + ' Tf ' + (c || PC.ink) + ' rg ' + N(x) + ' ' + N(yy) + ' Td (' + pEnc(s) + ') Tj ET');
    const rtx = (x, yy, s, f, z, c) => txt(x - pW(s, z || 9, f === 2), yy, s, f, z, c);
    const dot = (c, cx, cy, r) => { const k = .5523; put(c + ' rg ' + N(cx + r) + ' ' + N(cy) + ' m ' + N(cx + r) + ' ' + N(cy + r * k) + ' ' + N(cx + r * k) + ' ' + N(cy + r) + ' ' + N(cx) + ' ' + N(cy + r) + ' c ' + N(cx - r * k) + ' ' + N(cy + r) + ' ' + N(cx - r) + ' ' + N(cy + r * k) + ' ' + N(cx - r) + ' ' + N(cy) + ' c ' + N(cx - r) + ' ' + N(cy - r * k) + ' ' + N(cx - r * k) + ' ' + N(cy - r) + ' ' + N(cx) + ' ' + N(cy - r) + ' c ' + N(cx + r * k) + ' ' + N(cy - r) + ' ' + N(cx + r) + ' ' + N(cy - r * k) + ' ' + N(cx + r) + ' ' + N(cy) + ' c f'); };
    function head() {
      fill(PC.crim, 0, PH - 76, PW, 76);
      dot(PC.dark, ML + 22, PH - 38, 20);
      put(PC.pink + ' RG 1.6 w');
      put(N(ML + 13) + ' ' + N(PH - 36) + ' 18 13 re S');
      seg(PC.pink, ML + 13, PH - 32.5, ML + 31, PH - 32.5, 1.6);
      dot(PC.pink, ML + 26.5, PH - 40, 1.5);
      txt(ML + 52, PH - 33, 'RELOOKING', 2, 17, '1 1 1');
      txt(ML + 52, PH - 48, 'Alain Savary   ·   Tunis Belvédère', 1, 9, '1 0.82 0.88');
      rtx(PW - MR, PH - 33, meta.title, 2, 13.5, '1 1 1');
      rtx(PW - MR, PH - 48, meta.period, 1, 9, '1 0.82 0.88');
      seg(PC.pink, 0, PH - 76, PW, PH - 76, 1.4);
    }
    function foot() {
      seg(PC.line, ML, 44, PW - MR, 44, 0.4);
      txt(ML, 33, clipT('Relooking CRM  ·  ' + meta.section + '  ·  Édité le ' + meta.generated + '  ·  ' + meta.user, 330, 7), 1, 7, PC.mu);
      rtx(PW - MR, 33, 'Page ' + no + ' / @@T@@', 1, 7, PC.mu);
    }
    function newPage() { if (open) { foot(); pages.push(ops.join('\n')); } ops = []; open = true; no++; y = MT; head(); }
    const need = h => { if (y - h < MB) newPage(); };
    const api = {
      gap: h => { y -= h; },
      title(t) { need(30); y -= 2; fill(PC.crim, ML, y - 15, RW, 15); txt(ML + 7, y - 10.8, t, 2, 9, '1 1 1'); y -= 23; },
      sub(t) { need(24); fill(PC.head, ML, y - 14, RW, 14); txt(ML + 6, y - 10, t, 2, 8.8, PC.ink); y -= 20; },
      kv(l, v, b) { need(12); txt(ML, y, l, 1, 8.6, PC.mu); rtx(PW - MR, y, v, b ? 2 : 1, 9, b ? PC.ink : PC.mu); y -= 13; },
      tot(l, v, strong) { need(15); if (strong) { fill(PC.crim, ML, y - 15, RW, 15); txt(ML + 6, y - 10.8, l, 2, 9, '1 1 1'); rtx(PW - MR - 6, y - 10.8, v, 2, 9.5, '1 1 1'); } else { txt(ML + 6, y - 10.8, l, 1, 8.6, PC.mu); rtx(PW - MR - 6, y - 10.8, v, 1, 9, PC.ink); } y -= 17; },
      note(t) { for (const l of wrapT(t, 120)) { need(11); txt(ML, y, l, 1, 7.8, PC.mu); y -= 10.5; } y -= 2; },
      table(cols, rows, opt) {
        opt = opt || {};
        const drawHead = () => { fill(PC.head, ML, y - 15, RW, 15); let x = ML; for (const c of cols) { if (c.a === 'r') rtx(x + c.w - 5, y - 10.4, c.t, 2, 8, PC.ink); else txt(x + 5, y - 10.4, c.t, 2, 8, PC.ink); x += c.w; } y -= 15; };
        need(30); drawHead();
        if (!rows.length) { need(15); txt(ML + 5, y - 10.4, opt.empty || 'Aucune donnée sur la période.', 1, 8.4, PC.mu); y -= 18; return; }
        rows.forEach((r, i) => {
          if (y - 13 < MB) { newPage(); drawHead(); }
          if (i % 2) fill(PC.row, ML, y - 13, RW, 13);
          let x = ML;
          cols.forEach((c, j) => {
            let v = r[j]; if (c.fmt) v = c.fmt(r[j]);
            const col = (typeof c.color === 'function') ? c.color(r[j], r) : (c.color || PC.ink);
            if (c.a === 'r') rtx(x + c.w - 5, y - 9.4, v, c.b ? 2 : 1, 8, col);
            else txt(x + 5, y - 9.4, clipT(v, c.w - 10, 8, c.b), c.b ? 2 : 1, 8, col);
            x += c.w;
          });
          seg(PC.line, ML, y - 13, PW - MR, y - 13, 0.3); y -= 13;
        });
        y -= 5;
      },
      end() { if (open) { foot(); pages.push(ops.join('\n')); } const n = pages.length; return pdfAssemble(pages.map(p => p.replace(/@@T@@/g, n))); }
    };
    newPage();
    return api;
  }

  /* ---------- Moteur Excel (classeur HTML ouvert par Excel) ---------- */
  function xlsBlob(meta, tables) {
    const width = Math.max(1, ...tables.map(t => t.columns.length));
    const cell = (v, c) => '<td' + (c && c.a === 'r' ? ' class="num"' : '') + '>' + esc(v == null ? '' : v) + '</td>';
    let body = '';
    tables.forEach((t, i) => {
      if (i) body += '<tr><td colspan="' + width + '"></td></tr>';
      if (t.title) body += '<tr><td class="ttl" colspan="' + width + '">' + esc(t.title) + '</td></tr>';
      body += '<tr>' + t.columns.map(c => '<th>' + esc(c.t) + '</th>').join('') + '</tr>';
      body += t.rows.length ? t.rows.map(r => '<tr>' + r.map((v, j) => cell(v, t.columns[j])).join('') + '</tr>').join('') : '<tr><td colspan="' + width + '">Aucune donnée sur la période.</td></tr>';
      (t.totals || []).forEach(x => { body += '<tr><td class="ttl" colspan="' + Math.max(1, width - 1) + '">' + esc(x[0]) + '</td><td class="ttl num">' + esc(x[1]) + '</td></tr>'; });
    });
    const h = '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8">'
      + '<style>table{border-collapse:collapse}td,th{font-family:Roboto,Arial,sans-serif;font-size:11px;border:0.5pt solid #cfd4d6;padding:3px 5px;vertical-align:top}th{background:#691129;color:#ffffff;font-weight:bold;text-align:left}.num{text-align:right;white-space:nowrap}.t1{font-size:16px;font-weight:bold;color:#691129;border:0;padding:2px}.t2{font-size:12px;color:#333333;border:0;padding:1px}.reg{font-size:10px;color:#666666;border:0;padding:1px}.ttl{font-weight:bold;background:#f0f2f2}</style></head><body><table>'
      + '<tr><td class="t1" colspan="' + width + '">RELOOKING — Alain Savary, Tunis Belvédère</td></tr>'
      + '<tr><td class="t2" colspan="' + width + '">' + esc(meta.title) + '</td></tr>'
      + '<tr><td class="t2" colspan="' + width + '">' + esc(meta.period) + '  (' + esc(meta.section) + ')</td></tr>'
      + '<tr><td class="reg" colspan="' + width + '">Édité le ' + esc(meta.generated) + '  ·  ' + esc(meta.user) + '</td></tr>'
      + '<tr><td colspan="' + width + '"></td></tr>'
      + body + '</table></body></html>';
    return new Blob(['\ufeff' + h], { type: 'application/vnd.ms-excel' });
  }

  /* ---------- Conversion matrice -> colonnes typées ---------- */
  const RW = 523;
  function toMatrix(headers, rows, widths) {
    const hs = headers.map(h => String(h == null ? '' : h).replace(/\s+/g, ' ').trim());
    const body = rows.map(r => hs.map((_, i) => r[i] == null ? '' : String(r[i])));
    if (!hs.length) return { columns: [], rows: body };
    const sample = body.slice(0, 400);
    let w;
    if (Array.isArray(widths) && widths.length === hs.length) w = widths.slice();
    else {
      const weights = hs.map((_, i) => Math.max(hs[i].length, ...sample.map(r => r[i].length), 5));
      const sum = weights.reduce((a, b) => a + b, 0);
      w = weights.map(x => Math.max(40, Math.round(x / sum * RW)));
    }
    const scale = RW / w.reduce((a, b) => a + b, 0);
    w = w.map(x => Math.round(x * scale));
    w[w.length - 1] += RW - w.reduce((a, b) => a + b, 0);
    const isNum = i => {
      let ok = 0, seen = 0;
      sample.forEach(r => { const v = r[i].replace(/[\s\u00a0]/g, ''); if (!v) return; seen++; if (/^[-+]?\d+([.,]\d+)?\s*(DT|%)?$/.test(v)) ok++; });
      return seen > 0 && ok / seen >= 0.6;
    };
    const columns = hs.map((t, i) => ({ t, w: Math.max(28, w[i]), a: isNum(i) ? 'r' : 'l' }));
    return { columns, rows: body };
  }

  const metaFrom = doc => ({ title: doc.title || '', period: doc.period || '', section: doc.section || '', generated: nowFR(), user: currentUser() });

  function pdf(doc) {
    const m = metaFrom(doc);
    const p = buildPdf(m);
    if (doc.subtitle) p.sub(doc.subtitle);
    (doc.kvs || []).forEach((kv, i, arr) => p.kv(kv[0], kv[1], kv[2] === undefined ? i === arr.length - 1 : kv[2]));
    if (doc.note) p.note(doc.note);
    (doc.tables || []).forEach(t => {
      if (t.title) { p.gap(4); p.title(t.title); }
      p.table(t.columns, t.rows, { empty: t.empty });
      (t.totals || []).forEach((x, i, arr) => p.tot(x[0], x[1], i === arr.length - 1));
    });
    download(p.end(), (doc.file || 'Relooking_export') + '.pdf');
  }

  function xls(doc) {
    download(xlsBlob(metaFrom(doc), doc.tables || []), (doc.file || 'Relooking_export') + '.xls');
  }

  function run(doc, kind) { if (kind === 'pdf') pdf(doc); else xls(doc); }

  window.RelookingExport = { today, fr: frD, nowFR, meta: metaFrom, matrix: toMatrix, run, pdf, xls, download, blob: pdfAssemble };
})();
