// Where a browser started by a test or a tool draws: an X display only, never the desktop's
// Wayland compositor.

/**
 * How GTK finds a Wayland compositor. Firefox prefers Wayland whenever one is reachable, so with
 * these set a browser opened on the desktop even when DISPLAY named an Xvfb.
 */
const WAYLAND_VARS = ["WAYLAND_DISPLAY", "WAYLAND_SOCKET"];

/**
 * A copy of `env` that reaches X11 only: no Wayland variables, GDK_BACKEND=x11 and
 * MOZ_ENABLE_WAYLAND=0, on `display` when given, else on the DISPLAY `env` already has.
 */
export function x11Only<T extends string | undefined>(
  env: Record<string, T>,
  display?: string,
): Record<string, T | string> {
  const out: Record<string, T | string> = { ...env };
  for (const name of WAYLAND_VARS) delete out[name];
  if (display !== undefined) out.DISPLAY = display;
  out.GDK_BACKEND = "x11";
  out.MOZ_ENABLE_WAYLAND = "0";
  return out;
}

/** Test Xvfbs start here (tools/e2e/launcher.ts takes the first free display from :100). */
const FIRST_TEST_DISPLAY = 100;

/**
 * Whether `display` may be a desktop's: below :100, where Xorg and XWayland take :0, or :1 and
 * up beside a second session or a stale lock. One it cannot read counts as a desktop's too.
 */
export function isDesktopDisplay(display: string): boolean {
  const number = /:(\d+)(\.\d+)?$/.exec(display)?.[1];
  return number === undefined || Number(number) < FIRST_TEST_DISPLAY;
}

/**
 * Why a headed test browser may not start on `env`'s display, or null when it may: on Linux it
 * needs an X display from :100 up, never a desktop's own. macOS draws with Cocoa, so its DISPLAY
 * does not matter.
 */
export function headedDisplayError(
  env: Record<string, string | undefined>,
  platform: string = process.platform,
): string | null {
  if (platform !== "linux") return null;
  const start = "start an Xvfb (for example `Xvfb :100 -screen 0 1280x800x24 &`), then run with";
  const hint = `${start} DISPLAY=:100 or another Xvfb :100 or higher`;
  const display = env.DISPLAY;
  if (!display) return `--headed: no X display (DISPLAY is unset); ${hint}.`;
  if (isDesktopDisplay(display))
    return `--headed: DISPLAY=${display} may be the desktop's own display, and test windows stay off it; ${hint}.`;
  return null;
}
