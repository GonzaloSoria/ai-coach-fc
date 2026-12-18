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
