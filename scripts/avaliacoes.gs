/**
 * Recebe as avaliações do site e grava na planilha (uma linha por avaliação).
 * Publicação: veja "Avaliação do site" no README.
 */
var ABA = 'Avaliacoes';
var CABECALHO = ['Data', 'Nota', 'Comentário', 'Página', 'Idioma', 'Tela'];

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
    var d = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var nota = Number(d.nota);
    if (!(nota >= 1 && nota <= 5) || nota % 1 !== 0) return resposta({ ok: false, erro: 'nota' });
    var texto = function (v, n) { return String(v == null ? '' : v).slice(0, n); };
    // Evita que um comentário seja interpretado como fórmula na planilha.
    var seguro = function (v) { return /^[=+\-@]/.test(v) ? "'" + v : v; };
    var planilha = SpreadsheetApp.getActiveSpreadsheet();
    var aba = planilha.getSheetByName(ABA) || planilha.insertSheet(ABA);
    if (aba.getLastRow() === 0) aba.appendRow(CABECALHO);
    aba.appendRow([
      new Date(), nota,
      seguro(texto(d.comentario, 500)), seguro(texto(d.pagina, 120)),
      seguro(texto(d.idioma, 10)), seguro(texto(d.tela, 12))
    ]);
    return resposta({ ok: true });
  } catch (err) {
    return resposta({ ok: false });
  } finally {
    try { lock.releaseLock(); } catch (x) { /* sem trava */ }
  }
}

function resposta(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
