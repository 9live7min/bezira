import type { ColorRGBA, Paint } from '@vector/core-doc';

export interface SwatchPresetItem {
  name: string;
  hex: string;
  rgba: ColorRGBA;
}

export interface SwatchPalettePreset {
  id: string;
  name: string;
  nameZh: string;
  swatches: SwatchPresetItem[];
}

type PaintWithoutId = Paint extends infer P
  ? P extends Paint
    ? Omit<P, 'id'>
    : never
  : never;

export interface GradientPresetItem {
  id: string;
  name: string;
  nameZh: string;
  previewCss: string;
  paint: PaintWithoutId;
}

export const SWATCH_PALETTE_PRESETS: readonly SwatchPalettePreset[] = [
  {
    id: 'swiss-international',
    name: 'Swiss International',
    nameZh: '瑞士国际网格',
    swatches: [
      { name: 'Paper', hex: '#f4f2ee', rgba: { r: 0.957, g: 0.949, b: 0.933, a: 1 } },
      { name: 'Vermilion', hex: '#e53424', rgba: { r: 0.898, g: 0.204, b: 0.141, a: 1 } },
      { name: 'Jet Ink', hex: '#111215', rgba: { r: 0.067, g: 0.071, b: 0.082, a: 1 } },
      { name: 'Slate', hex: '#71757c', rgba: { r: 0.443, g: 0.459, b: 0.486, a: 1 } },
      { name: 'Cobalt', hex: '#194dd5', rgba: { r: 0.098, g: 0.302, b: 0.835, a: 1 } },
    ],
  },
  {
    id: 'bauhaus-construct',
    name: 'Bauhaus Primary',
    nameZh: '包豪斯三原色',
    swatches: [
      { name: 'Cream', hex: '#f1ebde', rgba: { r: 0.945, g: 0.922, b: 0.871, a: 1 } },
      { name: 'Red', hex: '#d22d25', rgba: { r: 0.824, g: 0.176, b: 0.145, a: 1 } },
      { name: 'Yellow', hex: '#f1c222', rgba: { r: 0.945, g: 0.761, b: 0.133, a: 1 } },
      { name: 'Blue', hex: '#1846ad', rgba: { r: 0.094, g: 0.275, b: 0.678, a: 1 } },
      { name: 'Charcoal', hex: '#191817', rgba: { r: 0.098, g: 0.094, b: 0.09, a: 1 } },
    ],
  },
  {
    id: 'risograph-duotone',
    name: 'Risograph',
    nameZh: '孔版印刷',
    swatches: [
      { name: 'Ivory', hex: '#f2eddd', rgba: { r: 0.949, g: 0.929, b: 0.867, a: 1 } },
      { name: 'Fluo Pink', hex: '#fc497e', rgba: { r: 0.988, g: 0.286, b: 0.494, a: 1 } },
      { name: 'Med Blue', hex: '#215ed8', rgba: { r: 0.129, g: 0.369, b: 0.847, a: 1 } },
      { name: 'Sunflower', hex: '#f9ce28', rgba: { r: 0.976, g: 0.808, b: 0.157, a: 1 } },
      { name: 'Violet Ink', hex: '#2e1f58', rgba: { r: 0.18, g: 0.122, b: 0.345, a: 1 } },
    ],
  },
  {
    id: 'acid-chromatic',
    name: 'Acid Iridescent',
    nameZh: '酸性光谱',
    swatches: [
      { name: 'Obsidian', hex: '#0b0a12', rgba: { r: 0.043, g: 0.039, b: 0.071, a: 1 } },
      { name: 'Acid Lime', hex: '#b9fc2a', rgba: { r: 0.725, g: 0.988, b: 0.165, a: 1 } },
      { name: 'Hyper Cyan', hex: '#20e9f5', rgba: { r: 0.125, g: 0.914, b: 0.961, a: 1 } },
      { name: 'Plasma', hex: '#f234c2', rgba: { r: 0.949, g: 0.204, b: 0.761, a: 1 } },
      { name: 'Ultraviolet', hex: '#7b32f4', rgba: { r: 0.482, g: 0.196, b: 0.957, a: 1 } },
    ],
  },
  {
    id: 'jp-wabi-sabi',
    name: 'Wabi-Sabi',
    nameZh: '日式和风',
    swatches: [
      { name: 'Washi', hex: '#f3f0e9', rgba: { r: 0.953, g: 0.941, b: 0.914, a: 1 } },
      { name: 'Sumi Ink', hex: '#1d1c1a', rgba: { r: 0.114, g: 0.11, b: 0.102, a: 1 } },
      { name: 'Shu Red', hex: '#ce3022', rgba: { r: 0.808, g: 0.188, b: 0.133, a: 1 } },
      { name: 'Ai Indigo', hex: '#253554', rgba: { r: 0.145, g: 0.208, b: 0.329, a: 1 } },
      { name: 'Matcha', hex: '#9fad91', rgba: { r: 0.624, g: 0.678, b: 0.569, a: 1 } },
    ],
  },
  {
    id: 'saas-modern-ui',
    name: 'Modern UI',
    nameZh: '现代界面',
    swatches: [
      { name: 'Surface', hex: '#f9fafc', rgba: { r: 0.976, g: 0.98, b: 0.988, a: 1 } },
      { name: 'Dark', hex: '#11141b', rgba: { r: 0.067, g: 0.078, b: 0.106, a: 1 } },
      { name: 'Indigo', hex: '#4959f5', rgba: { r: 0.286, g: 0.349, b: 0.961, a: 1 } },
      { name: 'Emerald', hex: '#15b77b', rgba: { r: 0.082, g: 0.718, b: 0.482, a: 1 } },
      { name: 'Amber', hex: '#f5a825', rgba: { r: 0.961, g: 0.659, b: 0.145, a: 1 } },
    ],
  },
];

export const GRADIENT_PRESETS: readonly GradientPresetItem[] = [
  {
    id: 'linear-vapor-sunset',
    name: 'Vaporwave Sunset',
    nameZh: '合成波落日',
    previewCss: 'linear-gradient(180deg, #fcd63d, #fc5759, #a629b8)',
    paint: {
      type: 'GRADIENT_LINEAR',
      visible: true,
      opacity: 1,
      blendMode: 'NORMAL',
      handlePositions: [
        { x: 0.5, y: 0 },
        { x: 0.5, y: 1 },
        { x: 1, y: 0.5 },
      ],
      stops: [
        { position: 0, color: { r: 0.99, g: 0.84, b: 0.24, a: 1 } },
        { position: 0.5, color: { r: 0.99, g: 0.34, b: 0.35, a: 1 } },
        { position: 1, color: { r: 0.65, g: 0.16, b: 0.72, a: 1 } },
      ],
    },
  },
  {
    id: 'linear-swiss-cobalt',
    name: 'Cobalt Deep Slate',
    nameZh: '深海钴蓝',
    previewCss: 'linear-gradient(135deg, #1a4cd6, #0d1c42)',
    paint: {
      type: 'GRADIENT_LINEAR',
      visible: true,
      opacity: 1,
      blendMode: 'NORMAL',
      handlePositions: [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
        { x: 1, y: 0 },
      ],
      stops: [
        { position: 0, color: { r: 0.1, g: 0.3, b: 0.84, a: 1 } },
        { position: 1, color: { r: 0.05, g: 0.11, b: 0.26, a: 1 } },
      ],
    },
  },
  {
    id: 'radial-acid-aura',
    name: 'Acid Aura Glow',
    nameZh: '酸性光晕',
    previewCss: 'radial-gradient(circle, #bafc2b, #21e8f5, #0a0a12)',
    paint: {
      type: 'GRADIENT_RADIAL',
      visible: true,
      opacity: 1,
      blendMode: 'NORMAL',
      handlePositions: [
        { x: 0.5, y: 0.5 },
        { x: 0.98, y: 0.5 },
        { x: 0.5, y: 0.98 },
      ],
      stops: [
        { position: 0, color: { r: 0.73, g: 0.99, b: 0.17, a: 1 } },
        { position: 0.55, color: { r: 0.13, g: 0.91, b: 0.96, a: 0.85 } },
        { position: 1, color: { r: 0.04, g: 0.04, b: 0.07, a: 1 } },
      ],
    },
  },
  {
    id: 'angular-chromatic-disc',
    name: 'Chromatic Disc',
    nameZh: '光谱锥形',
    previewCss: 'conic-gradient(#f233c2, #21e8f5, #bafc2b, #f233c2)',
    paint: {
      type: 'GRADIENT_ANGULAR',
      visible: true,
      opacity: 1,
      blendMode: 'NORMAL',
      handlePositions: [
        { x: 0.5, y: 0.5 },
        { x: 1, y: 0.5 },
        { x: 0.5, y: 1 },
      ],
      stops: [
        { position: 0, color: { r: 0.95, g: 0.2, b: 0.76, a: 1 } },
        { position: 0.33, color: { r: 0.13, g: 0.91, b: 0.96, a: 1 } },
        { position: 0.66, color: { r: 0.73, g: 0.99, b: 0.17, a: 1 } },
        { position: 1, color: { r: 0.95, g: 0.2, b: 0.76, a: 1 } },
      ],
    },
  },
  {
    id: 'diamond-prism-flare',
    name: 'Diamond Prism',
    nameZh: '棱镜菱形',
    previewCss: 'linear-gradient(45deg, #fffaf0, #4d75f7, #14122e)',
    paint: {
      type: 'GRADIENT_DIAMOND',
      visible: true,
      opacity: 1,
      blendMode: 'NORMAL',
      handlePositions: [
        { x: 0.5, y: 0.5 },
        { x: 0.95, y: 0.5 },
        { x: 0.5, y: 0.95 },
      ],
      stops: [
        { position: 0, color: { r: 1, g: 0.98, b: 0.92, a: 1 } },
        { position: 0.45, color: { r: 0.3, g: 0.46, b: 0.97, a: 0.9 } },
        { position: 1, color: { r: 0.08, g: 0.07, b: 0.18, a: 1 } },
      ],
    },
  },
  {
    id: 'freeform-aurora-silk',
    name: 'Aurora Silk',
    nameZh: '极光丝绸',
    previewCss: 'linear-gradient(135deg, #14b88f, #387af5, #0f1429)',
    paint: {
      type: 'GRADIENT_FREEFORM',
      visible: true,
      opacity: 1,
      blendMode: 'NORMAL',
      mode: 'FREEFORM',
      points: [
        { id: 'a1', x: 0.2, y: 0.3, color: { r: 0.08, g: 0.72, b: 0.56, a: 1 }, radius: 0.7, strength: 1.0 },
        { id: 'a2', x: 0.7, y: 0.25, color: { r: 0.22, g: 0.48, b: 0.96, a: 1 }, radius: 0.75, strength: 1.1 },
        { id: 'a3', x: 0.5, y: 0.8, color: { r: 0.06, g: 0.08, b: 0.16, a: 1 }, radius: 0.85, strength: 1.2 },
      ],
    },
  },
];
