# AI Coach FC

Entrenador táctico con IA para EA Sports FC (Windows). Proyecto en desarrollo.

La app usa captura de pantalla pasiva, como OBS o Discord: no lee la memoria del juego ni inyecta nada.

## Paso 0: prueba de captura

Requisitos: Python 3.10 o superior en Windows, con el juego en modo **ventana sin bordes**.

```bash
pip install mss
python capture_test.py
```

Opciones:

- `--monitor 2`: captura otro monitor.
- `--delay 10`: espera 10 segundos antes de capturar (para hacer Alt+Tab al juego).
- `--out carpeta`: carpeta de salida (por defecto `captures/`).

El script guarda una captura completa, recortes de ejemplo (marcador, radar y energía) y muestra cuánto tarda cada captura.

## App web (dashboard)

La carpeta `docs/` tiene la app web, publicada con GitHub Pages en https://gonzalosoria.github.io/ai-coach-fc/. Se usa desde **Chrome o Edge en la PC**.

1. Elegí el **Plan del coach**: enfoque (Todo, Ataque, Defensa, Transiciones, Gestión), estilo de juego (Equilibrado, Posesión, Contraataque, Presión alta, Bloque bajo, Por bandas) y cuánto habla.
2. Tocá **Iniciar coach** y elegí la pantalla o la ventana del juego.
3. Subí el volumen: el coach te habla con voz natural mientras jugás.

No hace falta configurar ninguna API key: la web usa el [servidor del coach](#servidor-del-coach).

### Cómo mira el partido

- Captura **toda la pantalla** una vez por segundo.
- Cada 6 segundos (configurable) le manda a Gemini un mini-clip de 4 fotogramas, así ve cómo se mueven los jugadores.
- Anota en la **libreta del coach** lo que observa (patrones del rival, tus aciertos y vicios) y usa esa libreta en los análisis siguientes para detectar errores repetidos.
- Te **habla** cuando tiene una indicación útil, alineada al enfoque y al estilo elegidos, sin repetir la misma frase.

### La voz del coach (Gemini Live)

Las indicaciones son **habladas**, no escritas. El análisis decide qué decir y una sesión de **Gemini Live** (audio nativo) lo dice con voz natural, mirando el último fotograma del partido. Tarda alrededor de 0,5-0,9 s en empezar a hablar.

- En Configuración se elige la voz (Puck, Fenrir, Charon, Orus, Kore, Aoede) y el modelo de voz.
- En el panel **Voz del coach** cada indicación queda como un audio: con ▶ se escucha de nuevo sin gastar la API. El texto solo aparece si activás **Subtítulos**.
- Si Gemini Live no responde, habla la voz del navegador como respaldo.

### Modos

- **En vivo:** indicaciones habladas, libreta y tablero del partido.
- **Pre-partido:** analiza la plantilla rival y arma el plan según tu estilo.
- **Post-partido:** diagnóstico con la libreta y los momentos guardados, más un único objetivo para el próximo partido.
- **Historial:** partidos analizados, guardados en el navegador.
- **Entrenamiento:** pegás un link de YouTube (partido pro, análisis táctico o tutorial), el coach lo estudia y te propone lecciones. Las que guardes pasan a su memoria y las usa en todos los modos.

### Modelos y límites

- Análisis en vivo: `gemini-flash-lite-latest` (responde en 1-3 s).
- Voz: `gemini-3.1-flash-live-preview` (también se puede elegir `gemini-4-live` o `gemini-3.8-live`).
- Reportes y videos: `gemini-flash-latest`, con Flash-Lite como respaldo si está saturado.

Todos los usuarios comparten la cuota de la API key del servidor. Con el plan gratis hay un límite diario de pedidos: si se alcanza, la app pausa 30 segundos y avisa. El servidor además limita los pedidos por IP.

### Base de conocimiento (`docs/meta_actual.json`)

Reglas de FC 27 que se inyectan en cada análisis: cambios de jugabilidad, tácticas meta, defensa, ataque, transiciones, gestión y señales visuales para reconocer errores en pantalla. Se puede editar desde Configuración. Se armó con estas fuentes (diciembre de 2026):

- [EA: FC 27 Gameplay Deep Dive](https://www.ea.com/games/ea-sports-fc/fc-27/news/pitch-notes-fc27-gameplay-deep-dive)
- [Football Gaming Zone: resumen del deep dive](https://footballgamingzone.com/ea-sports-fc/ea-fc-27-gameplay-deep-dive-everything-announced/)
- [XP Gained: cambios en la defensa manual](https://xpgained.co.uk/patch-notes/ea-sports-fc-27-manual-defence-overhaul-ai-defending)
- [Dexerto: formaciones y tácticas](https://www.dexerto.com/wikis/ea-fc-27/best-formations-and-custom-tactics/)
- [EasySBC: formaciones meta](https://www.easysbc.io/news/fc-27-best-formations-meta-tactics/)
- [Unplayed: formaciones pro](https://unplayed.gg/blog/fc-27-best-formations)
- [PlayMuchBetter: cómo defender en FC 27](https://www.playmuchbetter.com/en/guides/how-to-defend-in-fc-27)
- [FIFPlay: consejos de defensa](https://www.fifplay.com/fc-27-defending-tips/)
- [Gamerpapers: presión y segundo hombre](https://en.gamerpapers.com/fc-27-pressing-guide-team-press/)
- [Red Bull: 10 consejos de un pro](https://www.redbull.com/int-en/ea-fc-27-guide-tips)
- [games.gg: guía de remates](https://games.gg/ea-sports-fc-27/guides/ea-fc-27-shooting-guide/)
- [FIFPlay: consejos de ataque](https://www.fifplay.com/fc-27-attacking-tips/)

## Servidor del coach

La API key de Gemini no puede estar en la web: GitHub Pages es público y cualquiera podría copiarla y gastar la cuota. Por eso hay un servidor mínimo en `worker/` (un **Cloudflare Worker**, gratis) que:

- guarda la key como secreto;
- entrega a la web **tokens temporales de un solo uso** para Gemini Live (la voz se conecta directo a Google con ese token);
- reenvía a Gemini los análisis, solo con los modelos permitidos;
- acepta solo pedidos de la web publicada (y de `localhost` para pruebas) y limita los pedidos por IP.

### Publicarlo (una sola vez)

1. Creá una cuenta gratis en https://dash.cloudflare.com y entrá una vez a **Workers & Pages** para activar tu subdominio `workers.dev`.
2. En Cloudflare: **My Profile → API Tokens → Create Token**, con la plantilla **Edit Cloudflare Workers**. Copiá el token.
3. En GitHub: **Settings → Secrets and variables → Actions → New repository secret** y cargá:
   - `CLOUDFLARE_API_TOKEN`: el token del paso 2.
   - `GEMINI_API_KEY`: tu API key de Gemini (https://aistudio.google.com/apikey). Conviene generar una nueva para esto.
   - `CLOUDFLARE_ACCOUNT_ID` (opcional): solo si el token tiene acceso a más de una cuenta.
4. En GitHub: **Actions → Servidor del coach → Run workflow**.

La Action publica el Worker, prueba que responda y escribe su URL en `docs/config.js`, así la web queda conectada sola. Cada cambio en `worker/` lo vuelve a publicar.

### Modo desarrollador

Para probar sin el servidor, abrí la web con `#dev` al final de la URL (por ejemplo `http://localhost:8000/#dev`): en Configuración aparece un campo para una key que queda solo en ese navegador. Los usuarios no lo ven.

## Probar la web en tu PC

Para probarla en tu PC sin publicarla:

```bash
cd docs
python -m http.server 8000
```

Después abrí http://localhost:8000.
