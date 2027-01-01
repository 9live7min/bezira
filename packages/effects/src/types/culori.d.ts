declare module 'culori' {
  export interface CuloriRgb {
    mode: 'rgb';
    r: number;
    g: number;
    b: number;
    alpha?: number;
  }

  export interface CuloriHsl {
    mode: 'hsl';
    h?: number;
    s: number;
    l: number;
    alpha?: number;
  }

  export interface CuloriHsv {
    mode: 'hsv';
    h?: number;
    s: number;
    v: number;
    alpha?: number;
  }

  export interface CuloriOklab {
    mode: 'oklab';
    l: number;
    a: number;
    b: number;
    alpha?: number;
  }

  export interface CuloriOklch {
    mode: 'oklch';
    l: number;
    c: number;
    h?: number;
    alpha?: number;
  }

  export interface CuloriOther {
    mode: string;
    alpha?: number;
    [key: string]: unknown;
  }

  export type CuloriColor =
    | CuloriRgb
    | CuloriHsl
    | CuloriHsv
    | CuloriOklab
    | CuloriOklch
    | CuloriOther;

  export function parse(color: string): CuloriColor | undefined;

  export function converter(mode: 'rgb'): (color: CuloriColor | string) => CuloriRgb | undefined;
  export function converter(mode: 'hsl'): (color: CuloriColor | string) => CuloriHsl | undefined;
  export function converter(mode: 'hsv'): (color: CuloriColor | string) => CuloriHsv | undefined;
  export function converter(mode: 'oklab'): (color: CuloriColor | string) => CuloriOklab | undefined;
  export function converter(mode: 'oklch'): (color: CuloriColor | string) => CuloriOklch | undefined;
  export function converter(mode: string): (color: CuloriColor | string) => CuloriColor | undefined;

  export const rgb: (color: CuloriColor | string) => CuloriRgb | undefined;
  export const hsl: (color: CuloriColor | string) => CuloriHsl | undefined;
  export const hsv: (color: CuloriColor | string) => CuloriHsv | undefined;
  export const oklab: (color: CuloriColor | string) => CuloriOklab | undefined;
  export const oklch: (color: CuloriColor | string) => CuloriOklch | undefined;

  export function formatHex(color: CuloriColor | string): string | undefined;
  export function formatHex8(color: CuloriColor | string): string | undefined;
  export function formatRgb(color: CuloriColor | string): string | undefined;
  export function formatHsl(color: CuloriColor | string): string | undefined;
  export function formatCss(color: CuloriColor | string): string | undefined;

  export function displayable(color: CuloriColor | string): boolean;
  export function clampRgb<T extends CuloriColor>(color: T): T;
  export function toGamut(
    dest?: 'rgb',
    mode?: 'oklch' | 'lch',
    delta?: ((a: CuloriColor, b: CuloriColor) => number) | null,
    jnd?: number
  ): (color: CuloriColor | string) => CuloriRgb | undefined;

  export function wcagLuminance(color: CuloriColor | string): number;
  export function wcagContrast(
    a: CuloriColor | string,
    b: CuloriColor | string
  ): number;

  export function interpolate(
    colors: Array<CuloriColor | string>,
    mode?: string
  ): (t: number) => CuloriColor;
}
