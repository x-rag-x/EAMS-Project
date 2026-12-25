/**
 * exportLibs.shared.js
 * Loads the Excel and PDF libraries from this server the first time somebody exports, not when the page opens.
 *   MusterLibs.excel() / MusterLibs.pdf()   promise of ExcelJS / pdfMake
 *   MusterLibs.saveSheets('Teachers.xlsx', [{ name: 'Teachers', rows: [[...], ...], widths: [16, 30] }])
 */
(function (root) {
  'use strict';

  var pending = {};

  function loadScript(src) {
    if (!pending[src]) {
      pending[src] = new Promise(function (resolve, reject) {
        var el = document.createElement('script');
        el.src = src;
        el.onload = resolve;
        el.onerror = function () {
          delete pending[src]; // the next click tries again
          el.remove();
          reject(new Error('The export files could not be loaded. Check your connection and try again.'));
        };
        document.head.appendChild(el);
      });
    }
    return pending[src];
  }

  function excel() {
    if (root.ExcelJS) return Promise.resolve(root.ExcelJS);
    return loadScript('/vendor/exceljs.min.js').then(function () { return root.ExcelJS; });
  }

  // The fonts add themselves to pdfMake, so they load after it
  function pdf() {
    return (root.pdfMake ? Promise.resolve() : loadScript('/vendor/pdfmake.min.js'))
      .then(function () { return loadScript('/vendor/vfs_fonts.js'); })
      .then(function () { return loadScript('/js/shared/cambriaVfs.shared.js?v=1.0.0'); })
      .then(function () { return root.pdfMake; });
  }

  function saveBlob(blob, fileName) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
  }

  function saveSheets(fileName, sheets) {
    return excel().then(function (ExcelJS) {
      var wb = new ExcelJS.Workbook();
      sheets.forEach(function (sheet) {
        // Excel allows 31 characters in a tab name, and none of these
        var ws = wb.addWorksheet(String(sheet.name || 'Sheet').replace(/[\\/*?:[\]]/g, ' ').slice(0, 31));
        ws.addRows(sheet.rows);
        (sheet.widths || []).forEach(function (w, i) { ws.getColumn(i + 1).width = w; });
      });
      return wb.xlsx.writeBuffer();
    }).then(function (buf) {
      saveBlob(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), fileName);
    });
  }

  root.MusterLibs = { excel: excel, pdf: pdf, saveSheets: saveSheets };
})(window);
