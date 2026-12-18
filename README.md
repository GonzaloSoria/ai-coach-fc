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

1. Tocá el engranaje (Configuración) y pegá tu API key de Gemini. Se saca gratis en https://aistudio.google.com/apikey, sin facturación, y queda guardada solo en tu navegador.
2. Elegí el **Plan del coach**: enfoque (Todo, Ataque, Defensa, Transiciones, Gestión), estilo de juego (Equilibrado, Posesión, Contraataque, Presión alta, Bloque bajo, Por bandas) y cuánto habla.
3. Tocá **Iniciar coach** y elegí la pantalla o la ventana del juego.

### Cómo mira el partido

- Captura **toda la pantalla** una vez por segundo.
- Cada 6 segundos (configurable) le manda a Gemini un mini-clip de 4 fotogramas, así ve cómo se mueven los jugadores.
- Anota en la **libreta del coach** lo que observa (patrones del rival, tus aciertos y vicios) y usa esa libreta en los análisis siguientes para detectar errores repetidos.
- Te **habla** cuando tiene una indicación útil, alineada al enfoque y al estilo elegidos, sin repetir la misma frase.

### Modos

- **En vivo:** indicaciones por voz, libreta y tablero del partido.
- **Pre-partido:** analiza la plantilla rival y arma el plan según tu estilo.
- **Post-partido:** diagnóstico con la libreta y los momentos guardados, más un único objetivo para el próximo partido.
- **Historial:** partidos analizados, guardados en el navegador.
- **Entrenamiento:** pegás un link de YouTube (partido pro, análisis táctico o tutorial), el coach lo estudia y te propone lecciones. Las que guardes pasan a su memoria y las usa en todos los modos.

### Modelos y límites

En vivo se usa `gemini-flash-lite-latest` (responde en 1-3 s). Para reportes y videos, `gemini-flash-latest`, con Flash-Lite como respaldo si está saturado. Con el plan gratis hay un límite diario de pedidos: si se alcanza, la app pausa 30 segundos y avisa.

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

Para probarla en tu PC sin publicarla:

```bash
cd docs
python -m http.server 8000
```

Después abrí http://localhost:8000.
