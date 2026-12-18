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

La carpeta `docs/` tiene la versión web, que se publica con GitHub Pages. Se usa desde **Chrome o Edge en la PC**:

1. Abrí la página y tocá **⚙ Configuración** para pegar tu API key de Gemini (se guarda solo en tu navegador). Se saca gratis en https://aistudio.google.com/apikey, sin facturación. Sin key funciona en modo solo captura.
2. Tocá **▶ Iniciar coach** y elegí la pantalla o la ventana del FC.
3. Ajustá las zonas (marcador, radar, energía) arrastrando sobre la vista previa.
4. **⧉ Avatar flotante** abre una ventanita siempre visible con el coach.

Pestañas: **En vivo** (consejos cada N segundos, con voz), **Pre-partido** (analiza la plantilla rival), **Post-partido** (reporte de los momentos guardados, con un objetivo para el próximo partido) e **Historial** (partidos analizados, guardados en el navegador).

Modelos: en vivo se usa `gemini-flash-lite-latest` (responde en 1-2 s) y para los reportes `gemini-flash-latest`, con Flash-Lite como respaldo si está saturado. Se pueden cambiar en Configuración.

Para probarla en tu PC sin publicarla:

```bash
cd docs
python -m http.server 8000
```

Después abrí http://localhost:8000.
