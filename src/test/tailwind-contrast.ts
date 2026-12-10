/**
 * Test helper: resolves the Tailwind colour classes of a surface (text plus a solid or gradient
 * background) to RGB and measures WCAG contrast, in light or dark mode. Alpha stops are blended
 * over the page's card colour for that mode, as the browser would.
 */
import colors from "tailwindcss/colors";

type Rgb = [number, number, number];
export type Mode = "light" | "dark";

// --card from src/index.css (:root and .dark). Keep in step if the theme changes.
const CARD: Record<Mode, Rgb> = { light: hsl(204, 100, 99), dark: hsl(226, 22, 12) };

function hsl(h: number, s: number, l: number): Rgb {
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round((l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255);
  };
  return [f(0), f(8), f(4)];
}

const hex = (value: string): Rgb => {
  const h = value.replace("#", "");
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
};

/** "red-500", "[#a0694a]", "white", optionally with "/25" alpha. */
function resolve(token: string, mode: Mode): Rgb {
  const [name, alphaText] = token.split("/");
  let rgb: Rgb;
  if (name === "white") rgb = [255, 255, 255];
  else if (name.startsWith("[#")) rgb = hex(name.slice(1, -1));
  else {
    const [hue, shade] = name.split("-");
    const value = (colors as unknown as Record<string, Record<string, string> | undefined>)[hue]?.[shade];
    if (!value) throw new Error(`Unknown Tailwind colour: ${token}`);
    rgb = hex(value);
  }
  const alpha = alphaText ? Number(alphaText) / 100 : 1;
  return rgb.map((v, i) => Math.round(v * alpha + CARD[mode][i] * (1 - alpha))) as Rgb;
}

/** The value of `prefix-*` for this mode: a `dark:` class wins in dark mode. */
function pick(classes: string, prefix: "text" | "from" | "to" | "bg", mode: Mode): string | undefined {
  const tokens = classes.split(/\s+/);
  const find = (variant: string) =>
    tokens.find((t) => t.startsWith(`${variant}${prefix}-`) && !t.startsWith(`${variant}${prefix}-gradient`))?.slice(variant.length + prefix.length + 1);
  return (mode === "dark" ? find("dark:") : undefined) ?? find("");
}

const luminance = ([r, g, b]: Rgb) => {
  const lin = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};

export const contrast = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/** Lowest text contrast over every background stop of the surface (both gradient ends, or the solid bg). */
export function minTextContrast(classes: string, mode: Mode): number {
  const text = pick(classes, "text", mode);
  const gradient = [pick(classes, "from", mode), pick(classes, "to", mode)].filter(Boolean) as string[];
  const stops = gradient.length ? gradient : ([pick(classes, "bg", mode)].filter(Boolean) as string[]);
  if (!text || stops.length === 0) throw new Error(`No text or background colour in: ${classes}`);
  return Math.min(...stops.map((stop) => contrast(resolve(text, mode), resolve(stop, mode))));
}

/** The hue family of every gradient stop, e.g. ["red", "red"]. */
export function gradientHues(classes: string, mode: Mode): string[] {
  return [pick(classes, "from", mode), pick(classes, "to", mode)].map((stop) => stop?.split("/")[0].replace(/-\d+$/, "") ?? "");
}
