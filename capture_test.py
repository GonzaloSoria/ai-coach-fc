"""
AI Coach FC - Prueba de captura de pantalla (paso 0).

Que hace:
  1. Lista los monitores que detecta.
  2. Espera unos segundos para que cambies al juego (Alt+Tab).
  3. Guarda una captura completa del monitor elegido.
  4. Guarda recortes de ejemplo (marcador, radar, energia) para verificar las zonas.
  5. Mide cuanto tarda cada captura, para confirmar que el impacto es minimo.

Es captura pasiva (como OBS/Discord): no toca el proceso del juego.

Uso:
  pip install mss
  python capture_test.py                 # monitor 1, espera 5 s
  python capture_test.py --monitor 2 --delay 10
"""

import argparse
import ctypes
import sys
import time
from datetime import datetime
from pathlib import Path

import mss
import mss.tools

# Zonas de ejemplo en PORCENTAJE de la pantalla (x, y, ancho, alto).
# Son aproximadas: la idea de esta prueba es ver si caen bien y ajustarlas.
REGIONES = {
    "marcador": (0.02, 0.02, 0.22, 0.07),  # arriba a la izquierda
    "radar":    (0.36, 0.80, 0.28, 0.18),  # abajo al centro
    "energia":  (0.30, 0.55, 0.40, 0.30),  # zona central-baja (jugador controlado)
}


def activar_dpi_awareness() -> None:
    """En Windows, usar pixeles fisicos para que las coordenadas no salgan corridas
    cuando el escalado esta en 125%/150%."""
    if sys.platform != "win32":
        return
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)  # Per-monitor DPI aware
    except Exception:
        try:
            ctypes.windll.user32.SetProcessDPIAware()
        except Exception:
            pass


def a_pixeles(monitor: dict, region: tuple) -> dict:
    x, y, w, h = region
    return {
        "left": monitor["left"] + int(monitor["width"] * x),
        "top": monitor["top"] + int(monitor["height"] * y),
        "width": max(1, int(monitor["width"] * w)),
        "height": max(1, int(monitor["height"] * h)),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Prueba de captura de AI Coach FC")
    parser.add_argument("--monitor", type=int, default=1, help="Numero de monitor (1 = principal)")
    parser.add_argument("--delay", type=int, default=5, help="Segundos de espera antes de capturar")
    parser.add_argument("--out", default="captures", help="Carpeta de salida")
    args = parser.parse_args()

    activar_dpi_awareness()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")

    crear_sct = getattr(mss, "MSS", None) or mss.mss  # mss.MSS en versiones nuevas
    with crear_sct() as sct:
        print("Monitores detectados:")
        for i, m in enumerate(sct.monitors):
            nombre = "todos juntos" if i == 0 else f"monitor {i}"
            print(f"  [{i}] {nombre}: {m['width']}x{m['height']} en ({m['left']},{m['top']})")

        if not 1 <= args.monitor < len(sct.monitors):
            sys.exit(f"Monitor {args.monitor} no existe.")
        mon = sct.monitors[args.monitor]

        for s in range(args.delay, 0, -1):
            print(f"Capturando en {s}... (cambia al juego)", end="\r", flush=True)
            time.sleep(1)
        print(" " * 50, end="\r")

        # 1) Captura completa
        shot = sct.grab(mon)
        full_path = out / f"{stamp}_completa.png"
        mss.tools.to_png(shot.rgb, shot.size, output=str(full_path))
        print(f"OK  Captura completa: {full_path} ({shot.width}x{shot.height})")

        # 2) Recortes de ejemplo
        for nombre, reg in REGIONES.items():
            box = a_pixeles(mon, reg)
            img = sct.grab(box)
            p = out / f"{stamp}_{nombre}.png"
            mss.tools.to_png(img.rgb, img.size, output=str(p))
            print(f"OK  Recorte '{nombre}': {p} ({img.width}x{img.height})")

        # 3) Rendimiento
        n = 20
        t0 = time.perf_counter()
        for _ in range(n):
            sct.grab(mon)
        t_full = (time.perf_counter() - t0) / n * 1000

        radar_box = a_pixeles(mon, REGIONES["radar"])
        t0 = time.perf_counter()
        for _ in range(n):
            sct.grab(radar_box)
        t_radar = (time.perf_counter() - t0) / n * 1000

        print("\nRendimiento (promedio de 20 capturas):")
        print(f"  Pantalla completa: {t_full:.1f} ms")
        print(f"  Solo radar:        {t_radar:.1f} ms")
        print("\nAbri la carpeta de capturas y fijate si los recortes caen donde deben.")


if __name__ == "__main__":
    main()
