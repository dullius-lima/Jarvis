<template>
  <section class="manual-wrap">
    <header class="manual-head">
      <h2>📘 Manual de Operação — Celular, Tablet, TV, Relógio e PC</h2>
      <p>Guia direto de instalação, permissões, sensibilidade de voz e atualização automática por dispositivo.</p>
    </header>

    <div class="device-grid">
      <article class="dev-card">
        <h3>📱 Celular (Galaxy S25) &amp; Tablet Android</h3>
        <ul>
          <li><strong>Instalador:</strong> <a href="http://163.176.111.18/download/jarvis.apk" target="_blank">http://163.176.111.18/download/jarvis.apk</a></li>
          <li><strong>Permissões:</strong> Microfone, Câmera, Localização/GPS, Sobreposição (<em>Aparecer sobre outros apps</em>), Bateria (<em>Irrestrito</em>) e <em>Acessibilidade → JARVIS Core</em>.</li>
          <li><strong>Comportamento:</strong> Globo 3D flutuante móvel, mini-chat ao tocar e escuta com identificação de locutor sem bloquear respostas.</li>
        </ul>
      </article>

      <article class="dev-card">
        <h3>📺 Smart TV (TCL / Android TV)</h3>
        <ul>
          <li><strong>Instalador:</strong> <a href="http://163.176.111.18/download/jarvis-tv.apk" target="_blank">http://163.176.111.18/download/jarvis-tv.apk</a></li>
          <li><strong>Compilação na VM:</strong> execute <code>./build_tv.sh</code> no Termius e instale via ADB / Bugjaeger.</li>
          <li><strong>Sensibilidade em sala com TV:</strong> use <strong>50% a 80%</strong> para evitar disparo com áudio da própria TV.</li>
        </ul>
      </article>

      <article class="dev-card">
        <h3>⌚ Relógio (Galaxy Watch Ultra / Wear OS)</h3>
        <ul>
          <li><strong>Instalador:</strong> <a href="http://163.176.111.18/download/jarvis-watch.apk" target="_blank">http://163.176.111.18/download/jarvis-watch.apk</a></li>
          <li><strong>Compilação na VM:</strong> execute <code>./build_watch.sh</code> no Termius e envie via Bugjaeger (com Wi-Fi ativo).</li>
          <li><strong>Uso:</strong> ativação rápida por botão/comando sem drenar bateria.</li>
        </ul>
      </article>

      <article class="dev-card">
        <h3>💻 Computador / Notebook (Windows)</h3>
        <ul>
          <li><strong>Experiência:</strong> Globo 3D flutuante móvel + mini-chat no canto da tela conectado à malha <code>/ws</code> (<code>pc_windows</code>).</li>
          <li><strong>Atualizações:</strong> alterações de backend, prompts, agentes e telas web entram ao recarregar/abrir o painel sem precisar reinstalar APK.</li>
        </ul>
      </article>
    </div>

    <div class="sens-box">
      <h3>🎙️ Sensibilidade do Microfone (50% a 250%)</h3>
      <ul>
        <li><strong>50%–80% (Anti-Ruído):</strong> TV ligada, música ou ar-condicionado forte (fale até ~50 cm).</li>
        <li><strong>90%–130% (Equilibrado):</strong> uso na mesa/escritório em tom normal (0,5 m a 1,5 m).</li>
        <li><strong>140%–180% (Voz Suave):</strong> ambiente silencioso e fala natural/baixa (1,5 m a 3 m).</li>
        <li><strong>190%–250% (Máxima):</strong> maior distância (3 m a 5 m) ou voz baixa.</li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.manual-wrap { display: flex; flex-direction: column; gap: 16px; color: #f1f5f9; }
.manual-head h2 { margin: 0 0 4px; font-size: 1.2rem; color: #38bdf8; }
.manual-head p { margin: 0; color: #94a3b8; font-size: 0.88rem; }
.device-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px; }
.dev-card, .sens-box { background: rgba(15, 23, 42, 0.88); border: 1px solid rgba(56, 189, 248, 0.25); border-radius: 12px; padding: 14px; }
.dev-card h3, .sens-box h3 { margin: 0 0 8px; font-size: 1rem; color: #7dd3fc; }
.dev-card ul, .sens-box ul { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 6px; font-size: 0.85rem; color: #cbd5e1; }
a { color: #38bdf8; word-break: break-all; }
code { background: rgba(2, 6, 23, 0.8); padding: 2px 6px; border-radius: 4px; color: #bae6fd; }
</style>
