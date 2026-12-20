/* Avaliação do site. As respostas vão para uma planilha do Google (Apps Script).
 * Para ativar: publique scripts/avaliacoes.gs (veja o README) e cole o endereço
 * do aplicativo da web em AVALIACAO_URL. Sem endereço, a seção fica oculta. */
(function () {
  'use strict';
  var AVALIACAO_URL = '';

  var sec = document.getElementById('avaliar');
  if (!sec || !AVALIACAO_URL) return;
  sec.hidden = false;

  var form = document.getElementById('aval-form');
  var msg = document.getElementById('aval-msg');
  var btn = document.getElementById('aval-enviar');
  var com = document.getElementById('aval-com');
  var cont = document.getElementById('aval-cont');
  var CHAVE = 'gp-avaliacao-enviada';
  var INTERVALO = 24 * 3600 * 1000;

  function lerEnvio() { try { return Number(localStorage.getItem(CHAVE)) || 0; } catch (e) { return 0; } }
  function gravarEnvio() { try { localStorage.setItem(CHAVE, String(Date.now())); } catch (e) { /* sem armazenamento */ } }
  function aviso(t, erro) { msg.textContent = t; msg.className = 'aval-msg' + (erro ? ' erro' : ' ok'); }

  com.addEventListener('input', function () { cont.textContent = com.value.length + '/500'; });

  function jaEnviou() {
    if (Date.now() - lerEnvio() < INTERVALO) {
      aviso('Obrigado! Sua avaliação já foi recebida.', false);
      btn.disabled = true;
      return true;
    }
    return false;
  }
  jaEnviou();

  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (jaEnviou()) return;
    var nota = form.querySelector('input[name="nota"]:checked');
    if (!nota) { aviso('Escolha uma nota de 1 a 5 estrelas.', true); return; }
    if (form.elements.site.value) { aviso('Obrigado!', false); return; } // isca anti-robô
    var corpo = {
      nota: Number(nota.value),
      comentario: com.value.trim().slice(0, 500),
      pagina: (location.hash || '#/').slice(0, 120),
      idioma: (navigator.language || '').slice(0, 10),
      tela: window.innerWidth + 'x' + window.innerHeight
    };
    btn.disabled = true;
    aviso('Enviando…', false);
    // text/plain evita o preflight de CORS; o Apps Script não envia cabeçalhos CORS,
    // então a resposta é opaca (no-cors) e tratamos "sem erro de rede" como enviado.
    fetch(AVALIACAO_URL, {
      method: 'POST', mode: 'no-cors',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(corpo)
    }).then(function () {
      gravarEnvio();
      aviso('Obrigado pela sua avaliação!', false);
      form.reset(); cont.textContent = '0/500';
    }).catch(function () {
      btn.disabled = false;
      aviso('Não foi possível enviar agora. Tente novamente em instantes.', true);
    });
  });
})();
