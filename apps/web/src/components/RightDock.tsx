import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalSpaceAround,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalSpaceAround,
  Eye,
  EyeOff,
  LayoutGrid,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Repeat,
  Trash2,
} from 'lucide-react';
import {
  cloneDocument,
  createNodeId,
  type ArtboardRefNode,
  type BlendMode,
  type ColorRGBA,
  type DocOp,
  type Effect,
  type FrameNode,
  type NodeId,
  type Paint,
  type SceneNode,
  type ShapeNode,
  type Stroke,
  type TextNode,
  type VectorNetwork,
} from '@vector/core-doc';
import {
  addFreeformStop,
  getExportCompatibilityWarnings,
  normalizeEffect,
  parseColor,
  RASTER_DPI_PRESETS,
  rgbaToHex,
  rgbaToOklch,
} from '@vector/effects';
import {
  composeMatrix,
  decomposeMatrix,
  type AlignToMode,
} from '@vector/geometry';
import { AutoLayoutPanel } from '../panels/layout/AutoLayoutPanel.js';
import { DesignSystemPanel } from '../panels/design-system/DesignSystemPanel.js';
import { ImageAndPrintPanel } from '../panels/effects/ImageAndPrintPanel.js';
import { ArtboardRefInspector } from '../panels/inspector/ArtboardRefInspector.js';
import { ExportQuickSection } from '../panels/inspector/ExportQuickSection.js';
import { SoftProofCompactBanner } from '../panels/inspector/SoftProofCompactBanner.js';
import { ExperimentalTypeSection } from '../panels/typography/ExperimentalTypeSection.js';
import { VectorEditPanel } from '../panels/vector/VectorEditPanel.js';
import {
  GRADIENT_PRESETS,
  SWATCH_PALETTE_PRESETS,
} from '../presets/color-presets.js';
import { useEditorStore } from '../store/editor-store.js';
import { NumericExprInput } from './NumericExprInput.js';
import { LiveColorInput } from './LiveColorInput.js';

function scaleVectorNetworkToSize(
  network: VectorNetwork,
  oldSize: { width: number; height: number },
  newSize: { width: number; height: number }
): VectorNetwork {
  const sx = oldSize.width > 1e-4 ? newSize.width / oldSize.width : 1;
  const sy = oldSize.height > 1e-4 ? newSize.height / oldSize.height : 1;
  if (Math.abs(sx - 1) < 1e-6 && Math.abs(sy - 1) < 1e-6) return network;
  return {
    vertices: network.vertices.map((v) => ({
      ...v,
      x: v.x * sx,
      y: v.y * sy,
    })),
    segments: network.segments.map((s) => ({
      ...s,
      ...(s.tangentStart
        ? { tangentStart: { x: s.tangentStart.x * sx, y: s.tangentStart.y * sy } }
        : {}),
      ...(s.tangentEnd
        ? { tangentEnd: { x: s.tangentEnd.x * sx, y: s.tangentEnd.y * sy } }
        : {}),
    })),
    regions: network.regions.map((r) => ({
      fillRule: r.fillRule,
      loops: r.loops.map((l) => [...l]),
    })),
  };
}

const BLEND_MODES: BlendMode[] = [
  'NORMAL',
  'PASS_THROUGH',
  'MULTIPLY',
  'SCREEN',
  'OVERLAY',
  'DARKEN',
  'LIGHTEN',
  'COLOR_DODGE',
  'COLOR_BURN',
  'HARD_LIGHT',
  'SOFT_LIGHT',
  'DIFFERENCE',
  'EXCLUSION',
  'HUE',
  'SATURATION',
  'COLOR',
  'LUMINOSITY',
];

const EFFECT_TYPES: Effect['type'][] = [
  'DROP_SHADOW',
  'INNER_SHADOW',
  'LAYER_BLUR',
  'BACKGROUND_BLUR',
  'GLOW',
  'EDGE_FEATHER',
  'NOISE',
];

const PIVOT_POINTS: Array<{ x: number; y: number; label: string }> = [
  { x: 0, y: 0, label: 'TL' },
  { x: 0.5, y: 0, label: 'TC' },
  { x: 1, y: 0, label: 'TR' },
  { x: 0, y: 0.5, label: 'CL' },
  { x: 0.5, y: 0.5, label: 'C' },
  { x: 1, y: 0.5, label: 'CR' },
  { x: 0, y: 1, label: 'BL' },
  { x: 0.5, y: 1, label: 'BC' },
  { x: 1, y: 1, label: 'BR' },
];

function formatOklch(color: ColorRGBA): string {
  const ok = rgbaToOklch(color);
  return `oklch(${(ok.l * 100).toFixed(1)}% ${ok.c.toFixed(3)} ${ok.h.toFixed(1)}°)`;
}

function localizeExportCompatWarning(warning: string, locale: string): string {
  if (locale !== 'zh-CN') return warning;

  let m = warning.match(
    /^\[RASTER EFFECT\] "([^"]+)" is a raster effect \((\d+) DPI\) and cannot export as pure vector in SVG; (.+)\.$/
  );
  if (m) {
    const detail = m[3]!.includes('SVG filter')
      ? '将采用 SVG 滤镜近似或栅格回退'
      : '需要栅格回退（无法以纯矢量表达）';
    return `[栅格效果] “${m[1]}” 为栅格效果（${m[2]} DPI），无法以纯矢量导出至 SVG，${detail}。`;
  }

  m = warning.match(
    /^\[RASTER EFFECT\] "([^"]+)" is a raster effect \((\d+) DPI\) and will be rasterized in PDF output\.$/
  );
  if (m) {
    return `[栅格效果] “${m[1]}” 为栅格效果（${m[2]} DPI），导出 PDF 时将进行栅格化处理。`;
  }

  m = warning.match(
    /^\[DPI\] "([^"]+)" has no explicit rasterDpi set \(defaults to (\d+) DPI; 300\+ DPI recommended for print PDF\)\.$/
  );
  if (m) {
    return `[DPI 提示] “${m[1]}” 未显式指定 rasterDpi（默认 ${m[2]} DPI；印刷级 PDF 建议 300+ DPI）。`;
  }

  m = warning.match(
    /^\[LOW DPI\] "([^"]+)" uses rasterDpi=(\d+) DPI, which is below 300 DPI print quality for PDF export\.$/
  );
  if (m) {
    return `[低分辨率] “${m[1]}” 当前 rasterDpi=${m[2]} DPI，低于印刷级 PDF 所需的 300 DPI 标准。`;
  }

  m = warning.match(
    /^\[RASTER FALLBACK\] Freeform\/mesh fill \(([^)]+)\) is not natively supported as pure vector in ([A-Z]+);/
  );
  if (m) {
    return `[栅格回退] 自由/网格渐变（${m[1]}）在 ${m[2]} 中无原生纯矢量支持，导出时将栅格化或三角网细分。`;
  }

  m = warning.match(
    /^\[RASTER FALLBACK\] ([A-Z_]+) has no native pure-vector gradient primitive in ([A-Z]+)/
  );
  if (m) {
    return `[栅格回退] ${m[1]} 在 ${m[2]} 中无原生纯矢量渐变图元，需要栅格化或近似渲染。`;
  }

  m = warning.match(
    /^\[VECTOR OUTLINE\] Stroke alignment "([^"]+)" is not natively supported in SVG/
  );
  if (m) {
    return `[矢量转轮廓] 描边对齐模式 “${m[1]}” 在 SVG 中不原生支持（SVG 仅支持居中描边），需扩展为路径轮廓。`;
  }

  m = warning.match(
    /^\[VECTOR OUTLINE\] Variable-width stroke profile requires stroke-to-outline expansion for lossless ([A-Z]+) export\.$/
  );
  if (m) {
    return `[矢量转轮廓] 可变宽描边曲线需执行描边转轮廓以无损导出至 ${m[1]}。`;
  }

  m = warning.match(
    /^\[RASTER EFFECT\] (\d+) procedural print texture\(s\) require rasterization on ([A-Z]+) export\.$/
  );
  if (m) {
    return `[栅格效果] ${m[1]} 个程序化印刷肌理层在导出 ${m[2]} 时需要栅格化。`;
  }

  m = warning.match(
    /^\[RASTER BAKE\] Non-destructive ImageAdjustments will be baked into raster image pixels on ([A-Z]+) export\.$/
  );
  if (m) {
    return `[栅格烘焙] 非破坏图像调色在导出 ${m[1]} 时将烘焙至栅格像素。`;
  }

  return warning;
}

function ColorSwatchInput({
  color,
  label,
  showOklch = false,
  onPreview,
  onChange,
}: {
  color: ColorRGBA;
  label?: string;
  showOklch?: boolean;
  onPreview?: (next: ColorRGBA) => void;
  onChange: (next: ColorRGBA) => void;
}) {
  const { t } = useTranslation();
  const hex = rgbaToHex(color, false);
  const [hexText, setHexText] = useState(hex);
  const [editing, setEditing] = useState(false);
  const [previewColor, setPreviewColor] = useState<ColorRGBA | null>(null);

  useEffect(() => {
    setPreviewColor(null);
  }, [hex]);

  const activeColor = previewColor ?? color;
  const activeHex = rgbaToHex(activeColor, false);
  const displayedHex = editing ? hexText : activeHex;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <LiveColorInput
          ariaLabel={label ?? t('inspector.color')}
          value={hex}
          onPreview={(nextHex) => {
            const parsed = parseColor(nextHex);
            if (!parsed) return;
            const next = { ...parsed, a: color.a };
            setPreviewColor(next);
            onPreview?.(next);
          }}
          onCommit={(nextHex) => {
            setPreviewColor(null);
            const parsed = parseColor(nextHex);
            if (parsed) {
              onChange({ ...parsed, a: color.a });
            }
          }}
        />
        <div className="vec-input-box" style={{ flex: 1 }}>
          <input
            className="vec-input tabular-nums"
            value={displayedHex}
            onFocus={() => {
              setEditing(true);
              setHexText(activeHex);
            }}
            onChange={(e) => setHexText(e.target.value)}
            onBlur={() => {
              setEditing(false);
              const parsed = parseColor(hexText);
              if (parsed) {
                onChange({ ...parsed, a: color.a });
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.currentTarget.blur();
              }
            }}
          />
        </div>
      </div>
      {showOklch && (
        <div
          className="tabular-nums"
          style={{
            fontSize: 10,
            color: 'var(--text-muted)',
            fontFamily: 'var(--font-mono)',
          }}
        >
          {formatOklch(activeColor)}
        </div>
      )}
    </div>
  );
}

const CJK_FONT_LABELS: Record<string, string> = {
  'microsoft yahei': '微软雅黑',
  'microsoft yahei ui': '微软雅黑 UI',
  simsun: '宋体',
  nsimsun: '新宋体',
  'simsun-extb': '宋体 ExtB',
  'simsun-extg': '宋体 ExtG',
  simhei: '黑体',
  kaiti: '楷体',
  fangsong: '仿宋',
  dengxian: '等线',
  stxingkai: '华文行楷',
  stkaiti: '华文楷体',
  stsong: '华文宋体',
  stzhongsong: '华文中宋',
  stliti: '华文隶书',
  sthupo: '华文琥珀',
  stcaiyun: '华文彩云',
  stxinwei: '华文新魏',
  stxihei: '华文细黑',
  stfangsong: '华文仿宋',
  fzshuti: '方正舒体',
  fzyaoti: '方正姚体',
  youyuan: '幼圆',
  lisu: '隶书',
  'microsoft jhenghei': '微软正黑体',
  'microsoft jhenghei ui': '微软正黑体 UI',
  mingliu: '细明体',
  pmingliu: '新细明体',
  'mingliu-extb': '细明体 ExtB',
  'noto sans sc': '思源黑体 (Noto Sans SC)',
  'noto serif sc': '思源宋体 (Noto Serif SC)',
  'source han sans sc': '思源黑体 SC',
  'source han sans cn': '思源黑体 CN',
  'source han serif sc': '思源宋体 SC',
  'source han serif cn': '思源宋体 CN',
  'pingfang sc': '苹方',
  'lxgw wenkai': '霞鹜文楷',
  'hp simplified hans': '惠普简体',
  'hp simplified jpan': '惠普日文',
  'yu gothic': '游ゴシック',
  'yu gothic ui': '游ゴシック UI',
  meiryo: 'メイリオ',
  'ms gothic': 'MS ゴシック',
  'ms pgothic': 'MS Pゴシック',
  'ms mincho': 'MS 明朝',
  'ms pmincho': 'MS P明朝',
  'malgun gothic': 'Malgun Gothic (韩文)',
};

const CJK_FONT_PATTERN =
  /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]|\b(SC|TC|CN|JP|KR|CJK|Hans|Hant|Han|YaHei|SimSun|NSimSun|SimHei|KaiTi|FangSong|DengXian|JhengHei|Gothic|Mincho|Meiryo|MingLiU|PingFang|Songti|Heiti|Kaiti|STSong|STKaiti|STXingkai|STZhongsong|STLiti|STHupo|STCaiyun|STXinwei|STXihei|STFangsong|FZShuTi|FZYaoTi|YouYuan|LiSu|WenKai)\b/i;

function isCjkFontFamily(family: string): boolean {
  return (
    Boolean(CJK_FONT_LABELS[family.trim().toLowerCase()]) ||
    CJK_FONT_PATTERN.test(family)
  );
}

function formatFontOptionLabel(family: string, locale: string): string {
  if (locale === 'zh-CN') {
    const zh = CJK_FONT_LABELS[family.trim().toLowerCase()];
    if (zh && zh.toLowerCase() !== family.trim().toLowerCase()) {
      return `${zh} · ${family}`;
    }
  }
  return family;
}

export const RightDock: React.FC = () => {
  const { t } = useTranslation();
  const [width, setWidth] = useState(286);
  const [collapsed, setCollapsed] = useState(false);
  const [resizing, setResizing] = useState(false);
  const [alignTo, setAlignTo] = useState<AlignToMode>('SELECTION');

  const docRevision = useEditorStore((s) => s.docRevision);
  const theme = useEditorStore((s) => s.theme);
  const locale = useEditorStore((s) => s.locale);
  const systemFonts = useEditorStore((s) => s.systemFonts);
  const showLayoutGrids = useEditorStore((s) => s.showLayoutGrids);
  const softProofConfig = useEditorStore((s) => s.softProofConfig);
  const setSoftProofConfig = useEditorStore((s) => s.setSoftProofConfig);
  const keyAlignTargetId = useEditorStore((s) => s.keyAlignTargetId);
  const lastTransformDelta = useEditorStore((s) => s.lastTransformDelta);

  const getActiveTab = useEditorStore((s) => s.getActiveTab);
  const dispatchTx = useEditorStore((s) => s.dispatchTx);
  const setLiveNodePatches = useEditorStore((s) => s.setLiveNodePatches);
  const alignWithTarget = useEditorStore((s) => s.alignWithTarget);
  const distributeSelection = useEditorStore((s) => s.distributeSelection);
  const tidyUp = useEditorStore((s) => s.tidyUp);
  const setKeyAlignTargetId = useEditorStore((s) => s.setKeyAlignTargetId);
  const repeatLastTransform = useEditorStore((s) => s.repeatLastTransform);
  const recordTransformDelta = useEditorStore((s) => s.recordTransformDelta);
  const toggleLayoutGrids = useEditorStore((s) => s.toggleLayoutGrids);
  const setShowProceduralPanel = useEditorStore((s) => s.setShowProceduralPanel);
  const setShowNodeGraphDock = useEditorStore((s) => s.setShowNodeGraphDock);
  const setShowExplorationModal = useEditorStore((s) => s.setShowExplorationModal);
  const convertProceduralOrGraphToLayers = useEditorStore(
    (s) => s.convertProceduralOrGraphToLayers
  );
  const [presetPaletteIdx, setPresetPaletteIdx] = useState(0);
  const [fontSearch, setFontSearch] = useState('');

  void docRevision;
  const tab = getActiveTab();
  const doc = tab.store.getState();
  const activePage = doc.nodes[tab.activePageId];
  const selectedNodes = tab.selection
    .map((id) => doc.nodes[id])
    .filter((n): n is NonNullable<typeof n> => Boolean(n));

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    setResizing(true);
    const startX = e.clientX;
    const startW = width;
    const onMove = (ev: PointerEvent) => {
      const next = Math.max(240, Math.min(460, startW - (ev.clientX - startX)));
      setWidth(next);
    };
    const onUp = () => {
      setResizing(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  if (collapsed) {
    return (
      <aside className="vec-dock vec-dock-right vec-dock-collapsed">
        <button
          type="button"
          className="vec-btn vec-btn-icon"
          title={t('actions.expandPanel')}
          onClick={() => setCollapsed(false)}
          data-testid="btn-expand-right-dock"
        >
          <PanelRightOpen size={14} />
        </button>
      </aside>
    );
  }

  const primary = selectedNodes[0] ?? null;
  const editableNodes = selectedNodes.filter((n) => !n.locked);
  const decomposed = primary ? decomposeMatrix(primary.transform) : null;
  const rotationDeg = decomposed ? (decomposed.rotation * 180) / Math.PI : 0;
  const skewXDeg = decomposed ? (decomposed.skewX * 180) / Math.PI : 0;

  const updatePrimaryTransform = (patch: {
    tx?: number;
    ty?: number;
    rotationDeg?: number;
    skewXDeg?: number;
  }) => {
    if (!primary || !decomposed || editableNodes.length === 0) return;
    const nextRot =
      patch.rotationDeg !== undefined
        ? (patch.rotationDeg * Math.PI) / 180
        : decomposed.rotation;
    const nextSkewX =
      patch.skewXDeg !== undefined
        ? (patch.skewXDeg * Math.PI) / 180
        : decomposed.skewX;
    const nextTx = patch.tx ?? decomposed.tx;
    const nextTy = patch.ty ?? decomposed.ty;
    const dx = nextTx - decomposed.tx;
    const dy = nextTy - decomposed.ty;
    const dRot = nextRot - decomposed.rotation;
    const dSkew = nextSkewX - decomposed.skewX;

    const ops: DocOp[] = editableNodes.map((node) => {
      const nc = decomposeMatrix(node.transform);
      const nextMatrix = composeMatrix({
        tx: node.id === primary.id ? nextTx : nc.tx + dx,
        ty: node.id === primary.id ? nextTy : nc.ty + dy,
        rotation: node.id === primary.id ? nextRot : nc.rotation + dRot,
        scaleX: nc.scaleX,
        scaleY: nc.scaleY,
        skewX: node.id === primary.id ? nextSkewX : nc.skewX + dSkew,
      });
      return {
        op: 'update_node',
        nodeId: node.id,
        patch: { transform: nextMatrix },
      };
    });

    dispatchTx(ops, 'Transform Layer');
    recordTransformDelta({
      dx,
      dy,
      dRotation: dRot,
      dScaleX: 1,
      dScaleY: 1,
    });
  };

  const previewFills = (nextFills: Paint[]) => {
    if (!primary || editableNodes.length === 0) return;
    const patches: Record<NodeId, Partial<SceneNode>> = {};
    for (const n of editableNodes) {
      patches[n.id] = {
        fills: n.id === primary.id ? nextFills : nextFills.map((f) => ({ ...f })),
      };
    }
    setLiveNodePatches(patches);
  };

  const updateFills = (nextFills: Paint[], label = 'Update Fill') => {
    if (!primary || editableNodes.length === 0) return;
    const ops: DocOp[] = editableNodes.map((n) => ({
      op: 'update_node',
      nodeId: n.id,
      patch: {
        fills:
          n.id === primary.id
            ? nextFills
            : nextFills.map((f) => ({ ...cloneDocument(f), id: createNodeId() })),
      },
    }));
    dispatchTx(ops, label);
  };

  const previewStrokes = (nextStrokes: Stroke[]) => {
    if (!primary || editableNodes.length === 0) return;
    const patches: Record<NodeId, Partial<SceneNode>> = {};
    for (const n of editableNodes) {
      patches[n.id] = {
        strokes: n.id === primary.id ? nextStrokes : nextStrokes.map((s) => ({ ...s })),
      };
    }
    setLiveNodePatches(patches);
  };

  const updateStrokes = (nextStrokes: Stroke[], label = 'Update Stroke') => {
    if (!primary || editableNodes.length === 0) return;
    const ops: DocOp[] = editableNodes.map((n) => ({
      op: 'update_node',
      nodeId: n.id,
      patch: {
        strokes:
          n.id === primary.id
            ? nextStrokes
            : nextStrokes.map((s) => ({ ...cloneDocument(s), id: createNodeId() })),
      },
    }));
    dispatchTx(ops, label);
  };

  const previewEffects = (nextEffects: Effect[]) => {
    if (!primary || editableNodes.length === 0) return;
    const patches: Record<NodeId, Partial<SceneNode>> = {};
    for (const n of editableNodes) {
      patches[n.id] = {
        effects: n.id === primary.id ? nextEffects : nextEffects.map((e) => ({ ...e })),
      };
    }
    setLiveNodePatches(patches);
  };

  const updateEffects = (nextEffects: Effect[], label = 'Update Effects') => {
    if (!primary || editableNodes.length === 0) return;
    const ops: DocOp[] = editableNodes.map((n) => ({
      op: 'update_node',
      nodeId: n.id,
      patch: {
        effects:
          n.id === primary.id
            ? nextEffects
            : nextEffects.map((e) => ({ ...cloneDocument(e), id: createNodeId() })),
      },
    }));
    dispatchTx(ops, label);
  };

  const effectiveAlignTo: AlignToMode =
    selectedNodes.length === 1 && alignTo === 'SELECTION'
      ? 'ARTBOARD'
      : alignTo;

  const compatWarnings = primary
    ? [
        ...getExportCompatibilityWarnings(primary, 'SVG'),
        ...getExportCompatibilityWarnings(primary, 'PDF'),
      ]
    : [];

  return (
    <>
      <div
        className={`vec-resizer ${resizing ? 'is-dragging' : ''}`}
        onPointerDown={startResize}
      />
      <aside
        className="vec-dock vec-dock-right"
        style={{ width }}
        data-testid="right-dock"
      >
        <div className="vec-panel-header">
          <span>
            {selectedNodes.length > 1
              ? t('inspector.multiSelected', { count: selectedNodes.length })
              : primary
                ? primary.name
                : t('inspector.title')}
          </span>
          <button
            type="button"
            className="vec-btn vec-btn-icon vec-btn-sm"
            title={t('actions.collapsePanel')}
            onClick={() => setCollapsed(true)}
            data-testid="btn-collapse-right-dock"
          >
            <PanelRightClose size={13} />
          </button>
        </div>

        <div className="vec-scroll" style={{ flex: '1 1 auto' }}>
          {/* Empty Selection -> Page Settings */}
          {!primary && activePage && activePage.type === 'PAGE' && (
            <>
              <div className="vec-panel-section">
                <div className="vec-section-title">
                  <span>{t('inspector.pageSettings')}</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                    {t('inspector.pageBackground')}
                  </div>
                  <ColorSwatchInput
                    color={
                      theme === 'light' &&
                      activePage.background.r <= 0.14 &&
                      activePage.background.g <= 0.14 &&
                      activePage.background.b <= 0.16
                        ? { r: 232 / 255, g: 235 / 255, b: 240 / 255, a: 1 }
                        : activePage.background
                    }
                    label={t('inspector.pageBackground')}
                    showOklch
                    onPreview={(nextBg) =>
                      setLiveNodePatches({
                        [activePage.id]: { background: nextBg },
                      })
                    }
                    onChange={(nextBg) =>
                      dispatchTx(
                        [
                          {
                            op: 'update_node',
                            nodeId: activePage.id,
                            patch: { background: nextBg },
                          },
                        ],
                        'Update Page Background'
                      )
                    }
                  />
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 11,
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={activePage.layoutGridVisible}
                      onChange={(e) =>
                        dispatchTx(
                          [
                            {
                              op: 'update_node',
                              nodeId: activePage.id,
                              patch: { layoutGridVisible: e.target.checked },
                            },
                          ],
                          'Toggle Page Guides'
                        )
                      }
                    />
                    <span>{t('inspector.showLayoutGuides')}</span>
                  </label>
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 11,
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={showLayoutGrids}
                      onChange={() => toggleLayoutGrids()}
                    />
                    <span>{t('inspector.showLayoutGrids')}</span>
                  </label>
                </div>
              </div>

              {/* CMYK Soft-Proof & Print Capabilities */}
              <div className="vec-panel-section" data-testid="soft-proof-panel">
                <div className="vec-section-title">
                  <span>{t('colorMgmt.title')}</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 11,
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={softProofConfig.enabled}
                      onChange={(e) =>
                        setSoftProofConfig({ enabled: e.target.checked })
                      }
                      data-testid="chk-soft-proof-enabled"
                    />
                    <span>{t('colorMgmt.enableSoftProof')}</span>
                  </label>

                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 11,
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={softProofConfig.highlightOutOfGamut}
                      onChange={(e) =>
                        setSoftProofConfig({
                          highlightOutOfGamut: e.target.checked,
                        })
                      }
                    />
                    <span>{t('colorMgmt.gamutWarning')}</span>
                  </label>

                  <div className="vec-slider-row">
                    <div className="vec-slider-head">
                      <span>{t('colorMgmt.tacLimit')}</span>
                      <span className="tabular-nums" style={{ fontFamily: 'var(--font-mono)' }}>
                        {Math.round(softProofConfig.totalInkLimit * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      className="vec-slider"
                      min={1.8}
                      max={4.0}
                      step={0.1}
                      value={softProofConfig.totalInkLimit}
                      onChange={(e) =>
                        setSoftProofConfig({
                          totalInkLimit: Number(e.target.value),
                        })
                      }
                    />
                  </div>

                  <div className="vec-grid-2">
                    <select
                      className="vec-select"
                      aria-label={t('colorMgmt.docUnits')}
                      value={doc.metadata.units}
                      onChange={(e) =>
                        dispatchTx(
                          [
                            {
                              op: 'set_metadata',
                              patch: {
                                units: e.target.value as 'px' | 'mm' | 'pt' | 'in',
                              },
                            },
                          ],
                          'Change Document Units'
                        )
                      }
                    >
                      <option value="px">px</option>
                      <option value="mm">mm</option>
                      <option value="pt">pt</option>
                      <option value="in">in</option>
                    </select>
                    <select
                      className="vec-select"
                      aria-label={t('colorMgmt.colorProfile')}
                      value={doc.metadata.colorProfile.mode}
                      onChange={(e) =>
                        dispatchTx(
                          [
                            {
                              op: 'set_metadata',
                              patch: {
                                colorProfile: {
                                  ...doc.metadata.colorProfile,
                                  mode: e.target.value as
                                    | 'sRGB'
                                    | 'CMYK_SOFT_PROOF',
                                },
                              },
                            },
                          ],
                          'Change Color Profile Mode'
                        )
                      }
                    >
                      <option value="sRGB">sRGB</option>
                      <option value="CMYK_SOFT_PROOF">
                        {t('colorMgmt.cmykSoftProofOption')}
                      </option>
                    </select>
                  </div>

                  <SoftProofCompactBanner />
                </div>
              </div>

              <ExportQuickSection hasSelection={false} />
            </>
          )}

          {/* Selection Active */}
          {primary && (
            <>
              {editableNodes.length === 0 && (
                <div
                  className="vec-warn-badge"
                  style={{ margin: '8px 10px 0' }}
                  data-testid="inspector-locked-notice"
                >
                  <AlertTriangle size={12} style={{ flexShrink: 0 }} />
                  <span>{t('inspector.lockedNotice')}</span>
                </div>
              )}
              {/* Align & Distribute + Align Target + Tidy Up */}
              <div className="vec-panel-section">
                <div className="vec-section-title">
                  <span>{t('inspector.alignDistribute')}</span>
                  <div className="vec-topbar-group">
                    <select
                      className="vec-select"
                      style={{ height: 20, fontSize: 10, width: 92 }}
                      value={alignTo}
                      onChange={(e) => setAlignTo(e.target.value as AlignToMode)}
                    >
                      <option value="SELECTION">
                        {t('inspector.alignToSelection')}
                      </option>
                      <option value="ARTBOARD">
                        {t('inspector.alignToArtboard')}
                      </option>
                      <option value="KEY_OBJECT">
                        {t('inspector.alignToKeyObject')}
                      </option>
                    </select>
                  </div>
                </div>

                {alignTo === 'KEY_OBJECT' && selectedNodes.length >= 2 && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      marginBottom: 6,
                    }}
                  >
                    <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                      {t('inspector.keyObject')}
                    </span>
                    <select
                      className="vec-select"
                      value={keyAlignTargetId ?? selectedNodes[0]!.id}
                      onChange={(e) => setKeyAlignTargetId(e.target.value)}
                    >
                      {selectedNodes.map((n) => (
                        <option key={n.id} value={n.id}>
                          {n.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 2,
                  }}
                >
                  <button
                    type="button"
                    className="vec-btn vec-btn-icon vec-btn-sm"
                    title={t('inspector.alignLeft')}
                    onClick={() => alignWithTarget('LEFT', effectiveAlignTo)}
                  >
                    <AlignStartVertical size={13} />
                  </button>
                  <button
                    type="button"
                    className="vec-btn vec-btn-icon vec-btn-sm"
                    title={t('inspector.alignCenterH')}
                    onClick={() => alignWithTarget('CENTER_H', effectiveAlignTo)}
                  >
                    <AlignCenterVertical size={13} />
                  </button>
                  <button
                    type="button"
                    className="vec-btn vec-btn-icon vec-btn-sm"
                    title={t('inspector.alignRight')}
                    onClick={() => alignWithTarget('RIGHT', effectiveAlignTo)}
                  >
                    <AlignEndVertical size={13} />
                  </button>
                  <button
                    type="button"
                    className="vec-btn vec-btn-icon vec-btn-sm"
                    title={t('inspector.alignTop')}
                    onClick={() => alignWithTarget('TOP', effectiveAlignTo)}
                  >
                    <AlignStartHorizontal size={13} />
                  </button>
                  <button
                    type="button"
                    className="vec-btn vec-btn-icon vec-btn-sm"
                    title={t('inspector.alignCenterV')}
                    onClick={() => alignWithTarget('CENTER_V', effectiveAlignTo)}
                  >
                    <AlignCenterHorizontal size={13} />
                  </button>
                  <button
                    type="button"
                    className="vec-btn vec-btn-icon vec-btn-sm"
                    title={t('inspector.alignBottom')}
                    onClick={() => alignWithTarget('BOTTOM', effectiveAlignTo)}
                  >
                    <AlignEndHorizontal size={13} />
                  </button>
                  <button
                    type="button"
                    className="vec-btn vec-btn-icon vec-btn-sm"
                    disabled={selectedNodes.length < 3}
                    title={t('inspector.distributeH')}
                    onClick={() => distributeSelection('HORIZONTAL')}
                  >
                    <AlignHorizontalSpaceAround size={13} />
                  </button>
                  <button
                    type="button"
                    className="vec-btn vec-btn-icon vec-btn-sm"
                    disabled={selectedNodes.length < 3}
                    title={t('inspector.distributeV')}
                    onClick={() => distributeSelection('VERTICAL')}
                  >
                    <AlignVerticalSpaceAround size={13} />
                  </button>
                  <button
                    type="button"
                    className="vec-btn vec-btn-icon vec-btn-sm"
                    disabled={selectedNodes.length < 2}
                    title={t('inspector.tidyUp')}
                    onClick={() => tidyUp()}
                    data-testid="btn-tidy-up"
                  >
                    <LayoutGrid size={13} />
                  </button>
                </div>
              </div>

              {/* Transform + Pivot + Repeat Transform */}
              {decomposed && (
                <div className="vec-panel-section">
                  <div className="vec-section-title">
                    <span>{t('inspector.transform')}</span>
                    <button
                      type="button"
                      className="vec-btn vec-btn-outline vec-btn-sm"
                      disabled={!lastTransformDelta}
                      title={`${t('inspector.repeatTransform')} (Ctrl+Alt+D)`}
                      onClick={() => repeatLastTransform(true)}
                      data-testid="btn-repeat-transform"
                    >
                      <Repeat size={11} />
                      <span>{t('inspector.repeatTransform')}</span>
                    </button>
                  </div>
                  <div className="vec-grid-2" style={{ marginBottom: 6 }}>
                    <NumericExprInput
                      label={t('inspector.x')}
                      title={t('inspector.xTooltip')}
                      ariaLabel="X"
                      value={decomposed.tx}
                      onCommit={(tx) => updatePrimaryTransform({ tx })}
                    />
                    <NumericExprInput
                      label={t('inspector.y')}
                      title={t('inspector.yTooltip')}
                      ariaLabel="Y"
                      value={decomposed.ty}
                      onCommit={(ty) => updatePrimaryTransform({ ty })}
                    />
                    <NumericExprInput
                      label={t('inspector.w')}
                      title={t('inspector.widthTooltip')}
                      ariaLabel="Width"
                      min={1}
                      value={primary.size.width}
                      onCommit={(widthVal) => {
                        if (editableNodes.length === 0) return;
                        const clampedW = Math.max(1, widthVal);
                        const ops: DocOp[] = editableNodes.map((n) => {
                          const nextSize = { width: clampedW, height: n.size.height };
                          return {
                            op: 'update_node',
                            nodeId: n.id,
                            patch: {
                              size: nextSize,
                              ...(n.type === 'VECTOR_PATH'
                                ? {
                                    network: scaleVectorNetworkToSize(
                                      n.network,
                                      n.size,
                                      nextSize
                                    ),
                                  }
                                : {}),
                            },
                          };
                        });
                        dispatchTx(ops, 'Resize Width');
                      }}
                    />
                    <NumericExprInput
                      label={t('inspector.h')}
                      title={t('inspector.heightTooltip')}
                      ariaLabel="Height"
                      min={1}
                      value={primary.size.height}
                      onCommit={(heightVal) => {
                        if (editableNodes.length === 0) return;
                        const clampedH = Math.max(1, heightVal);
                        const ops: DocOp[] = editableNodes.map((n) => {
                          const nextSize = { width: n.size.width, height: clampedH };
                          return {
                            op: 'update_node',
                            nodeId: n.id,
                            patch: {
                              size: nextSize,
                              ...(n.type === 'VECTOR_PATH'
                                ? {
                                    network: scaleVectorNetworkToSize(
                                      n.network,
                                      n.size,
                                      nextSize
                                    ),
                                  }
                                : {}),
                            },
                          };
                        });
                        dispatchTx(ops, 'Resize Height');
                      }}
                    />
                    <NumericExprInput
                      label={t('inspector.rotation')}
                      title={t('inspector.rotationTooltip')}
                      ariaLabel="Rotation"
                      suffix="°"
                      value={rotationDeg}
                      onCommit={(deg) =>
                        updatePrimaryTransform({ rotationDeg: deg })
                      }
                    />
                    <NumericExprInput
                      label={t('inspector.skewX')}
                      title={t('inspector.skewXTooltip')}
                      ariaLabel="Skew X"
                      suffix="°"
                      min={-85}
                      max={85}
                      value={skewXDeg}
                      onCommit={(deg) =>
                        updatePrimaryTransform({ skewXDeg: deg })
                      }
                    />
                  </div>

                  {/* 9-point transformOrigin selector */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                      {t('inspector.pivot')}
                    </span>
                    <div className="vec-pivot-grid">
                      {PIVOT_POINTS.map((p) => {
                        const active =
                          Math.abs(primary.transformOrigin.x - p.x) < 0.05 &&
                          Math.abs(primary.transformOrigin.y - p.y) < 0.05;
                        return (
                          <button
                            key={p.label}
                            type="button"
                            className={`vec-pivot-dot ${active ? 'is-active' : ''}`}
                            title={t(`inspector.pivots.${p.label}`)}
                            onClick={() =>
                              dispatchTx(
                                [
                                  {
                                    op: 'update_node',
                                    nodeId: primary.id,
                                    patch: {
                                      transformOrigin: { x: p.x, y: p.y },
                                    },
                                  },
                                ],
                                'Set Transform Origin'
                              )
                            }
                          />
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {/* Live Artboard Reference */}
              {primary.type === 'ARTBOARD_REF' && (
                <ArtboardRefInspector node={primary as ArtboardRefNode} />
              )}

              {/* Procedural / Node Graph Quick Studio Bridge */}
              {(primary.type === 'PROCEDURAL' || primary.type === 'NODE_GRAPH') && (
                <div className="vec-panel-section">
                  <div className="vec-section-title">
                    <span>
                      {primary.type === 'PROCEDURAL'
                        ? t('procedural.title')
                        : t('nodeGraph.title')}
                    </span>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <button
                      type="button"
                      className="vec-btn vec-btn-outline"
                      onClick={() =>
                        primary.type === 'PROCEDURAL'
                          ? setShowProceduralPanel(true)
                          : setShowNodeGraphDock(true)
                      }
                    >
                      <span>
                        {primary.type === 'PROCEDURAL'
                          ? t('p2.proceduralPanel')
                          : t('p2.nodeGraphDock')}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="vec-btn vec-btn-outline"
                      onClick={() => setShowExplorationModal(true)}
                    >
                      <span>{t('procedural.openExploration')}</span>
                    </button>
                    <button
                      type="button"
                      className="vec-btn vec-btn-primary"
                      onClick={() =>
                        void convertProceduralOrGraphToLayers(primary.id, false)
                      }
                    >
                      <span>{t('procedural.convertToLayers')}</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Auto Layout, Constraints & Layout Grids */}
              <AutoLayoutPanel node={primary} />

              {/* Vector Path / Boolean / Compound / Warp */}
              <VectorEditPanel selectedNodes={selectedNodes} />

              {/* Component Instance & Mode Overrides */}
              <DesignSystemPanel
                mode="inspector"
                selectedNodes={selectedNodes}
              />

              {/* Appearance & Masking */}
              <div className="vec-panel-section">
                <div className="vec-section-title">
                  <span>{t('inspector.appearance')}</span>
                </div>
                <div className="vec-grid-2">
                  <NumericExprInput
                    label="%"
                    title={t('inspector.opacity')}
                    min={0}
                    max={100}
                    value={Math.round(primary.opacity * 100)}
                    onCommit={(pct) => {
                      if (editableNodes.length === 0) return;
                      const nextOp = Math.max(0, Math.min(1, pct / 100));
                      dispatchTx(
                        editableNodes.map((n) => ({
                          op: 'update_node',
                          nodeId: n.id,
                          patch: { opacity: nextOp },
                        })),
                        'Update Opacity'
                      );
                    }}
                  />
                  <select
                    className="vec-select"
                    aria-label={t('inspector.blendMode')}
                    value={primary.blendMode}
                    onChange={(e) => {
                      if (editableNodes.length === 0) return;
                      const bm = e.target.value as BlendMode;
                      dispatchTx(
                        editableNodes.map((n) => ({
                          op: 'update_node',
                          nodeId: n.id,
                          patch: { blendMode: bm },
                        })),
                        'Change Blend Mode'
                      );
                    }}
                  >
                    {BLEND_MODES.map((m) => (
                      <option key={m} value={m}>
                        {t(`inspector.blendModes.${m}`)}
                      </option>
                    ))}
                  </select>
                </div>

                {primary.type === 'SHAPE' &&
                  (primary as ShapeNode).shapeKind === 'RECTANGLE' && (
                    <div style={{ marginTop: 6 }}>
                      <NumericExprInput
                        label={t('inspector.cornerRadius')}
                        title={t('inspector.cornerRadius')}
                        min={0}
                        value={(primary as ShapeNode).cornerRadii?.[0] ?? 0}
                        onCommit={(r) => {
                          const clamped = Math.max(0, r);
                          dispatchTx(
                            [
                              {
                                op: 'update_node',
                                nodeId: primary.id,
                                patch: {
                                  cornerRadii: [
                                    clamped,
                                    clamped,
                                    clamped,
                                    clamped,
                                  ],
                                },
                              },
                            ],
                            'Update Corner Radius'
                          );
                        }}
                      />
                    </div>
                  )}

                {primary.type === 'FRAME' && (
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      marginTop: 8,
                      fontSize: 11,
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={(primary as FrameNode).clipContent}
                      onChange={(e) =>
                        dispatchTx(
                          [
                            {
                              op: 'update_node',
                              nodeId: primary.id,
                              patch: { clipContent: e.target.checked },
                            },
                          ],
                          'Toggle Clip Content'
                        )
                      }
                    />
                    <span>{t('inspector.clipContent')}</span>
                  </label>
                )}

                {/* Masking */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    marginTop: 8,
                  }}
                >
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 5,
                      fontSize: 11,
                      cursor: 'pointer',
                      flex: 1,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={Boolean(primary.isMask)}
                      onChange={(e) =>
                        dispatchTx(
                          [
                            {
                              op: 'update_node',
                              nodeId: primary.id,
                              patch: e.target.checked
                                ? {
                                    isMask: true,
                                    maskType: primary.maskType ?? 'ALPHA',
                                  }
                                : { isMask: false },
                            },
                          ],
                          'Toggle Mask'
                        )
                      }
                    />
                    <span>{t('inspector.isMask')}</span>
                  </label>
                  {primary.isMask && (
                    <select
                      className="vec-select"
                      style={{ width: 108 }}
                      value={primary.maskType ?? 'ALPHA'}
                      onChange={(e) =>
                        dispatchTx(
                          [
                            {
                              op: 'update_node',
                              nodeId: primary.id,
                              patch: {
                                maskType: e.target.value as
                                  | 'ALPHA'
                                  | 'OUTLINE'
                                  | 'LUMINANCE',
                              },
                            },
                          ],
                          'Change Mask Type'
                        )
                      }
                    >
                      <option value="ALPHA">
                        {t('inspector.maskTypes.ALPHA')}
                      </option>
                      <option value="OUTLINE">
                        {t('inspector.maskTypes.OUTLINE')}
                      </option>
                      <option value="LUMINANCE">
                        {t('inspector.maskTypes.LUMINANCE')}
                      </option>
                    </select>
                  )}
                </div>
              </div>

              {/* Fills (Solid, Linear, Radial, Angular, Diamond, Freeform/Mesh) */}
              <div className="vec-panel-section">
                <div className="vec-section-title">
                  <span>{t('inspector.fill')}</span>
                  <button
                    type="button"
                    className="vec-btn vec-btn-icon vec-btn-sm"
                    title={t('inspector.addFill')}
                    onClick={() =>
                      updateFills(
                        [
                          ...primary.fills,
                          {
                            id: createNodeId(),
                            type: 'SOLID',
                            visible: true,
                            opacity: 1,
                            blendMode: 'NORMAL',
                            color: { r: 0.24, g: 0.51, b: 0.96, a: 1 },
                          },
                        ],
                        'Add Fill'
                      )
                    }
                  >
                    <Plus size={12} />
                  </button>
                </div>

                {primary.fills.map((paint, idx) => (
                  <div
                    key={paint.id}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      paddingBottom: idx < primary.fills.length - 1 ? 8 : 0,
                      marginBottom: idx < primary.fills.length - 1 ? 8 : 0,
                      borderBottom:
                        idx < primary.fills.length - 1
                          ? '1px solid var(--border-hairline)'
                          : 'none',
                    }}
                  >
                    <div
                      style={{ display: 'flex', alignItems: 'center', gap: 4 }}
                    >
                      <select
                        className="vec-select"
                        style={{ flex: 1 }}
                        value={paint.type}
                        onChange={(e) => {
                          const nextType = e.target.value;
                          const baseColor: ColorRGBA =
                            paint.type === 'SOLID'
                              ? paint.color
                              : paint.type === 'GRADIENT_FREEFORM'
                                ? (paint.points[0]?.color ?? {
                                    r: 0.24,
                                    g: 0.51,
                                    b: 0.96,
                                    a: 1,
                                  })
                                : paint.type !== 'IMAGE'
                                  ? (paint.stops[0]?.color ?? {
                                      r: 0.24,
                                      g: 0.51,
                                      b: 0.96,
                                      a: 1,
                                    })
                                  : { r: 0.24, g: 0.51, b: 0.96, a: 1 };

                          let nextPaint: Paint;
                          if (nextType === 'SOLID') {
                            nextPaint = {
                              id: paint.id,
                              type: 'SOLID',
                              visible: paint.visible,
                              opacity: paint.opacity,
                              blendMode: paint.blendMode,
                              color: baseColor,
                            };
                          } else if (nextType === 'GRADIENT_FREEFORM') {
                            nextPaint = {
                              id: paint.id,
                              type: 'GRADIENT_FREEFORM',
                              visible: paint.visible,
                              opacity: paint.opacity,
                              blendMode: paint.blendMode,
                              mode: 'FREEFORM',
                              points: [
                                {
                                  id: 'pt-1',
                                  x: 0.25,
                                  y: 0.3,
                                  color: baseColor,
                                  radius: 0.65,
                                  strength: 1,
                                },
                                {
                                  id: 'pt-2',
                                  x: 0.78,
                                  y: 0.72,
                                  color: { r: 0.92, g: 0.34, b: 0.62, a: 1 },
                                  radius: 0.65,
                                  strength: 1,
                                },
                              ],
                            };
                          } else {
                            const gradType = nextType as
                              | 'GRADIENT_LINEAR'
                              | 'GRADIENT_RADIAL'
                              | 'GRADIENT_ANGULAR'
                              | 'GRADIENT_DIAMOND';
                            nextPaint = {
                              id: paint.id,
                              type: gradType,
                              visible: paint.visible,
                              opacity: paint.opacity,
                              blendMode: paint.blendMode,
                              stops:
                                paint.type !== 'SOLID' &&
                                paint.type !== 'IMAGE' &&
                                paint.type !== 'GRADIENT_FREEFORM'
                                  ? paint.stops
                                  : [
                                      { position: 0, color: baseColor },
                                      {
                                        position: 1,
                                        color: { r: 0.54, g: 0.36, b: 0.96, a: 1 },
                                      },
                                    ],
                              handlePositions:
                                gradType === 'GRADIENT_LINEAR'
                                  ? [
                                      { x: 0, y: 0.5 },
                                      { x: 1, y: 0.5 },
                                      { x: 0.5, y: 1 },
                                    ]
                                  : [
                                      { x: 0.5, y: 0.5 },
                                      { x: 1, y: 0.5 },
                                      { x: 0.5, y: 1 },
                                    ],
                            };
                          }
                          const copy = [...primary.fills];
                          copy[idx] = nextPaint;
                          updateFills(copy);
                        }}
                      >
                        <option value="SOLID">{t('inspector.solid')}</option>
                        <option value="GRADIENT_LINEAR">
                          {t('inspector.linearGradient')}
                        </option>
                        <option value="GRADIENT_RADIAL">
                          {t('inspector.radialGradient')}
                        </option>
                        <option value="GRADIENT_ANGULAR">
                          {t('inspector.angularGradient')}
                        </option>
                        <option value="GRADIENT_DIAMOND">
                          {t('inspector.diamondGradient')}
                        </option>
                        <option value="GRADIENT_FREEFORM">
                          {t('inspector.freeformGradient')}
                        </option>
                      </select>
                      <button
                        type="button"
                        className="vec-btn vec-btn-icon vec-btn-sm"
                        title={t('inspector.toggleVisibility')}
                        onClick={() => {
                          const copy = [...primary.fills];
                          copy[idx] = { ...paint, visible: !paint.visible };
                          updateFills(copy);
                        }}
                      >
                        {paint.visible ? <Eye size={11} /> : <EyeOff size={11} />}
                      </button>
                      <button
                        type="button"
                        className="vec-btn vec-btn-icon vec-btn-sm"
                        title={t('inspector.removeFill')}
                        onClick={() =>
                          updateFills(
                            primary.fills.filter((_, i) => i !== idx),
                            'Remove Fill'
                          )
                        }
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>

                    {paint.type === 'SOLID' && (
                      <ColorSwatchInput
                        color={paint.color}
                        showOklch
                        onPreview={(nextColor) => {
                          const copy = [...primary.fills];
                          copy[idx] = { ...paint, color: nextColor };
                          previewFills(copy);
                        }}
                        onChange={(nextColor) => {
                          const copy = [...primary.fills];
                          copy[idx] = { ...paint, color: nextColor };
                          updateFills(copy);
                        }}
                      />
                    )}

                    {(paint.type === 'GRADIENT_LINEAR' ||
                      paint.type === 'GRADIENT_RADIAL' ||
                      paint.type === 'GRADIENT_ANGULAR' ||
                      paint.type === 'GRADIENT_DIAMOND') &&
                      paint.stops.map((stop, sIdx) => (
                        <div
                          key={sIdx}
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 2,
                          }}
                        >
                          <span
                            style={{ fontSize: 10, color: 'var(--text-muted)' }}
                          >
                            {sIdx === 0
                              ? t('inspector.stopStart')
                              : sIdx === paint.stops.length - 1
                                ? t('inspector.stopEnd')
                                : t('inspector.stopMid', { index: sIdx + 1 })}
                          </span>
                          <ColorSwatchInput
                            color={stop.color}
                            showOklch={sIdx === 0}
                            onPreview={(nextColor) => {
                              const nextStops = paint.stops.map((st, j) =>
                                j === sIdx ? { ...st, color: nextColor } : st
                              );
                              const copy = [...primary.fills];
                              copy[idx] = { ...paint, stops: nextStops };
                              previewFills(copy);
                            }}
                            onChange={(nextColor) => {
                              const nextStops = paint.stops.map((st, j) =>
                                j === sIdx ? { ...st, color: nextColor } : st
                              );
                              const copy = [...primary.fills];
                              copy[idx] = { ...paint, stops: nextStops };
                              updateFills(copy);
                            }}
                          />
                        </div>
                      ))}

                    {paint.type === 'GRADIENT_FREEFORM' && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {paint.points.map((pt, pIdx) => (
                          <div key={pt.id} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                            <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                              {t('inspector.freeformPoint', {
                                index: pIdx + 1,
                                x: Math.round(pt.x * 100),
                                y: Math.round(pt.y * 100),
                              })}
                            </span>
                            <ColorSwatchInput
                              color={pt.color}
                              onPreview={(nextColor) => {
                                const copy = [...primary.fills];
                                copy[idx] = {
                                  ...paint,
                                  points: paint.points.map((p) =>
                                    p.id === pt.id ? { ...p, color: nextColor } : p
                                  ),
                                };
                                previewFills(copy);
                              }}
                              onChange={(nextColor) => {
                                const copy = [...primary.fills];
                                copy[idx] = {
                                  ...paint,
                                  points: paint.points.map((p) =>
                                    p.id === pt.id ? { ...p, color: nextColor } : p
                                  ),
                                };
                                updateFills(copy);
                              }}
                            />
                          </div>
                        ))}
                        <button
                          type="button"
                          className="vec-btn vec-btn-outline vec-btn-sm"
                          onClick={() => {
                            const updated = addFreeformStop(paint, {
                              x: 0.5,
                              y: 0.5,
                              color: { r: 0.16, g: 0.72, b: 0.85, a: 1 },
                            });
                            const copy = [...primary.fills];
                            copy[idx] = updated;
                            updateFills(copy);
                          }}
                        >
                          <Plus size={11} />
                          <span>{t('inspector.addStop')}</span>
                        </button>
                      </div>
                    )}
                  </div>
                ))}

                {/* Curated Swatches & Gradient Presets */}
                <div
                  style={{
                    marginTop: 8,
                    paddingTop: 7,
                    borderTop: '1px solid var(--border-hairline)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                    }}
                  >
                    <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                      {t('inspector.colorPresets')}
                    </span>
                    <select
                      className="vec-select"
                      style={{ height: 20, fontSize: 10, width: 124 }}
                      value={presetPaletteIdx}
                      onChange={(e) => setPresetPaletteIdx(Number(e.target.value))}
                    >
                      {SWATCH_PALETTE_PRESETS.map((pal, pIdx) => (
                        <option key={pal.id} value={pIdx}>
                          {locale === 'zh-CN' ? pal.nameZh : pal.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                    {SWATCH_PALETTE_PRESETS[presetPaletteIdx]!.swatches.map((sw) => (
                      <button
                        key={sw.hex}
                        type="button"
                        title={`${sw.name} (${sw.hex})`}
                        style={{
                          width: 22,
                          height: 18,
                          borderRadius: 4,
                          border: '1px solid var(--border-strong)',
                          background: sw.hex,
                          cursor: 'pointer',
                          padding: 0,
                        }}
                        onClick={() => {
                          const base = [...primary.fills];
                          const nextPaint: Paint = {
                            id: base[0]?.id ?? createNodeId(),
                            type: 'SOLID',
                            visible: true,
                            opacity: 1,
                            blendMode: 'NORMAL',
                            color: { ...sw.rgba },
                          };
                          if (base.length === 0) base.push(nextPaint);
                          else base[0] = nextPaint;
                          updateFills(base, `Apply Swatch ${sw.name}`);
                        }}
                      />
                    ))}
                  </div>
                  <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                    {t('inspector.gradientPresets')}
                  </div>
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                    {GRADIENT_PRESETS.map((gp) => (
                      <button
                        key={gp.id}
                        type="button"
                        title={locale === 'zh-CN' ? gp.nameZh : gp.name}
                        style={{
                          width: 30,
                          height: 18,
                          borderRadius: 4,
                          border: '1px solid var(--border-strong)',
                          background: gp.previewCss,
                          cursor: 'pointer',
                          padding: 0,
                        }}
                        onClick={() => {
                          const base = [...primary.fills];
                          const nextPaint = {
                            ...cloneDocument(gp.paint),
                            id: base[0]?.id ?? createNodeId(),
                          } as Paint;
                          if (base.length === 0) base.push(nextPaint);
                          else base[0] = nextPaint;
                          updateFills(base, `Apply Gradient ${gp.name}`);
                        }}
                      />
                    ))}
                  </div>
                </div>
              </div>

              {/* Strokes */}
              <div className="vec-panel-section">
                <div className="vec-section-title">
                  <span>{t('inspector.stroke')}</span>
                  <button
                    type="button"
                    className="vec-btn vec-btn-icon vec-btn-sm"
                    title={t('inspector.addStroke')}
                    onClick={() =>
                      updateStrokes(
                        [
                          ...primary.strokes,
                          {
                            id: createNodeId(),
                            visible: true,
                            weight: 1,
                            align: 'CENTER',
                            cap: 'NONE',
                            join: 'MITER',
                            miterLimit: 4,
                            dashPattern: [],
                            dashOffset: 0,
                            paints: [
                              {
                                id: createNodeId(),
                                type: 'SOLID',
                                visible: true,
                                opacity: 1,
                                blendMode: 'NORMAL',
                                color: { r: 0.9, g: 0.92, b: 0.96, a: 1 },
                              },
                            ],
                          },
                        ],
                        'Add Stroke'
                      )
                    }
                  >
                    <Plus size={12} />
                  </button>
                </div>

                {primary.strokes.map((stroke, idx) => {
                  const firstSolid = stroke.paints.find((p) => p.type === 'SOLID');
                  const strokeColor: ColorRGBA =
                    firstSolid && firstSolid.type === 'SOLID'
                      ? firstSolid.color
                      : { r: 0.9, g: 0.92, b: 0.96, a: 1 };

                  return (
                    <div
                      key={stroke.id}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                        marginBottom: idx < primary.strokes.length - 1 ? 8 : 0,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <div style={{ flex: 1 }}>
                          <ColorSwatchInput
                            color={strokeColor}
                            onPreview={(nextColor) => {
                              const solidIdx = stroke.paints.findIndex(
                                (p) => p.type === 'SOLID'
                              );
                              const updatedSolid: Paint = {
                                id: firstSolid?.id ?? createNodeId(),
                                type: 'SOLID',
                                visible: firstSolid?.visible ?? true,
                                opacity: firstSolid?.opacity ?? 1,
                                blendMode: firstSolid?.blendMode ?? 'NORMAL',
                                color: nextColor,
                              };
                              const nextPaints: Paint[] =
                                solidIdx >= 0
                                  ? stroke.paints.map((p, pIdx) =>
                                      pIdx === solidIdx ? updatedSolid : p
                                    )
                                  : [updatedSolid, ...stroke.paints];
                              const copy = [...primary.strokes];
                              copy[idx] = { ...stroke, paints: nextPaints };
                              previewStrokes(copy);
                            }}
                            onChange={(nextColor) => {
                              const solidIdx = stroke.paints.findIndex(
                                (p) => p.type === 'SOLID'
                              );
                              const updatedSolid: Paint = {
                                id: firstSolid?.id ?? createNodeId(),
                                type: 'SOLID',
                                visible: firstSolid?.visible ?? true,
                                opacity: firstSolid?.opacity ?? 1,
                                blendMode: firstSolid?.blendMode ?? 'NORMAL',
                                color: nextColor,
                              };
                              const nextPaints: Paint[] =
                                solidIdx >= 0
                                  ? stroke.paints.map((p, pIdx) =>
                                      pIdx === solidIdx ? updatedSolid : p
                                    )
                                  : [updatedSolid, ...stroke.paints];
                              const copy = [...primary.strokes];
                              copy[idx] = { ...stroke, paints: nextPaints };
                              updateStrokes(copy);
                            }}
                          />
                        </div>
                        <button
                          type="button"
                          className="vec-btn vec-btn-icon vec-btn-sm"
                          title={t('inspector.removeStroke')}
                          onClick={() =>
                            updateStrokes(
                              primary.strokes.filter((_, i) => i !== idx),
                              'Remove Stroke'
                            )
                          }
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>

                      <div className="vec-grid-2">
                        <NumericExprInput
                          label={t('inspector.weight')}
                          min={0}
                          value={stroke.weight}
                          onCommit={(w) => {
                            const copy = [...primary.strokes];
                            copy[idx] = { ...stroke, weight: Math.max(0, w) };
                            updateStrokes(copy);
                          }}
                        />
                        <select
                          className="vec-select"
                          aria-label={t('inspector.align')}
                          value={stroke.align}
                          onChange={(e) => {
                            const copy = [...primary.strokes];
                            copy[idx] = {
                              ...stroke,
                              align: e.target.value as Stroke['align'],
                            };
                            updateStrokes(copy);
                          }}
                        >
                          <option value="INSIDE">{t('inspector.alignInside')}</option>
                          <option value="CENTER">{t('inspector.alignCenter')}</option>
                          <option value="OUTSIDE">{t('inspector.alignOutside')}</option>
                        </select>
                      </div>

                      <div className="vec-grid-3">
                        <select
                          className="vec-select"
                          aria-label={t('inspector.strokeCap')}
                          title={t('inspector.strokeCap')}
                          value={stroke.cap}
                          onChange={(e) => {
                            const copy = [...primary.strokes];
                            copy[idx] = {
                              ...stroke,
                              cap: e.target.value as Stroke['cap'],
                            };
                            updateStrokes(copy);
                          }}
                        >
                          <option value="NONE">{t('inspector.capNone')}</option>
                          <option value="ROUND">{t('inspector.capRound')}</option>
                          <option value="SQUARE">{t('inspector.capSquare')}</option>
                        </select>
                        <select
                          className="vec-select"
                          aria-label={t('inspector.strokeJoin')}
                          title={t('inspector.strokeJoin')}
                          value={stroke.join}
                          onChange={(e) => {
                            const copy = [...primary.strokes];
                            copy[idx] = {
                              ...stroke,
                              join: e.target.value as Stroke['join'],
                            };
                            updateStrokes(copy);
                          }}
                        >
                          <option value="MITER">{t('inspector.joinMiter')}</option>
                          <option value="ROUND">{t('inspector.joinRound')}</option>
                          <option value="BEVEL">{t('inspector.joinBevel')}</option>
                        </select>
                        <input
                          className="vec-input tabular-nums"
                          aria-label={t('inspector.strokeDash')}
                          title={`${t('inspector.strokeDash')} (e.g. 6, 4)`}
                          placeholder={t('inspector.strokeDash')}
                          defaultValue={(stroke.dashPattern ?? []).join(', ')}
                          key={`${stroke.id}-${(stroke.dashPattern ?? []).join(',')}`}
                          onBlur={(e) => {
                            const nums = e.target.value
                              .split(/[,\s]+/)
                              .map((s) => Number(s.trim()))
                              .filter((n) => Number.isFinite(n) && n > 0);
                            const copy = [...primary.strokes];
                            copy[idx] = { ...stroke, dashPattern: nums };
                            updateStrokes(copy, 'Update Dash Pattern');
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') e.currentTarget.blur();
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Effects + Raster DPI + Export Compatibility Warnings */}
              <div className="vec-panel-section" data-testid="effects-panel">
                <div className="vec-section-title">
                  <span>{t('inspector.effects')}</span>
                  <button
                    type="button"
                    className="vec-btn vec-btn-icon vec-btn-sm"
                    title={t('inspector.addEffect')}
                    onClick={() =>
                      updateEffects(
                        [
                          ...primary.effects,
                          normalizeEffect({
                            id: createNodeId(),
                            type: 'DROP_SHADOW',
                            rasterDpi: 144,
                          }),
                        ],
                        'Add Effect'
                      )
                    }
                    data-testid="btn-add-effect"
                  >
                    <Plus size={12} />
                  </button>
                </div>

                {primary.effects.map((fx, idx) => (
                  <div
                    key={fx.id}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 5,
                      paddingBottom: idx < primary.effects.length - 1 ? 8 : 0,
                      marginBottom: idx < primary.effects.length - 1 ? 8 : 0,
                      borderBottom:
                        idx < primary.effects.length - 1
                          ? '1px solid var(--border-hairline)'
                          : 'none',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                      <select
                        className="vec-select"
                        style={{ flex: 1 }}
                        value={fx.type}
                        onChange={(e) => {
                          const next = [...primary.effects];
                          next[idx] = normalizeEffect({
                            id: fx.id,
                            type: e.target.value as Effect['type'],
                            visible: fx.visible,
                            rasterDpi: fx.rasterDpi ?? 144,
                          });
                          updateEffects(next);
                        }}
                      >
                        {EFFECT_TYPES.map((et) => (
                          <option key={et} value={et}>
                            {t(`inspector.effectTypes.${et}`)}
                          </option>
                        ))}
                      </select>
                      <select
                        className="vec-select"
                        style={{ width: 68 }}
                        title={t('inspector.rasterDpi')}
                        value={fx.rasterDpi ?? 144}
                        onChange={(e) => {
                          const next = [...primary.effects];
                          next[idx] = {
                            ...fx,
                            rasterDpi: Number(e.target.value),
                          };
                          updateEffects(next);
                        }}
                      >
                        {RASTER_DPI_PRESETS.map((dpi) => (
                          <option key={dpi} value={dpi}>
                            {dpi}dpi
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="vec-btn vec-btn-icon vec-btn-sm"
                        title={t('inspector.toggleVisibility')}
                        onClick={() => {
                          const next = [...primary.effects];
                          next[idx] = { ...fx, visible: !fx.visible };
                          updateEffects(next);
                        }}
                      >
                        {fx.visible ? <Eye size={11} /> : <EyeOff size={11} />}
                      </button>
                      <button
                        type="button"
                        className="vec-btn vec-btn-icon vec-btn-sm"
                        title={t('inspector.removeEffect')}
                        onClick={() =>
                          updateEffects(
                            primary.effects.filter((_, j) => j !== idx),
                            'Remove Effect'
                          )
                        }
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>

                    {fx.type !== 'NOISE' ? (
                      <>
                        <div className="vec-grid-2">
                          <NumericExprInput
                            label={t('inspector.effectRadius')}
                            min={0}
                            value={fx.radius}
                            onCommit={(radius) => {
                              const next = [...primary.effects];
                              next[idx] = { ...fx, radius: Math.max(0, radius) };
                              updateEffects(next);
                            }}
                          />
                          {(fx.type === 'DROP_SHADOW' || fx.type === 'INNER_SHADOW') && (
                            <NumericExprInput
                              label={t('inspector.effectSpread')}
                              value={fx.spread}
                              onCommit={(spread) => {
                                const next = [...primary.effects];
                                next[idx] = { ...fx, spread };
                                updateEffects(next);
                              }}
                            />
                          )}
                        </div>
                        {(fx.type === 'DROP_SHADOW' ||
                          fx.type === 'INNER_SHADOW' ||
                          fx.type === 'GLOW') && (
                          <ColorSwatchInput
                            color={fx.color}
                            label={t('inspector.color')}
                            onPreview={(nextColor) => {
                              const next = [...primary.effects];
                              next[idx] = { ...fx, color: nextColor };
                              previewEffects(next);
                            }}
                            onChange={(nextColor) => {
                              const next = [...primary.effects];
                              next[idx] = { ...fx, color: nextColor };
                              updateEffects(next);
                            }}
                          />
                        )}
                      </>
                    ) : (
                      <NumericExprInput
                        label={t('inspector.effectAmount')}
                        min={0}
                        max={1}
                        step={0.05}
                        value={fx.amount}
                        onCommit={(amount) => {
                          const next = [...primary.effects];
                          next[idx] = {
                            ...fx,
                            amount: Math.max(0, Math.min(1, amount)),
                          };
                          updateEffects(next);
                        }}
                      />
                    )}
                  </div>
                ))}

                {Boolean(primary) && compatWarnings.length > 0 && (
                  <div className="vec-warn-badge" style={{ marginTop: 6 }}>
                    <AlertTriangle size={12} style={{ flexShrink: 0, marginTop: 1 }} />
                    <span>
                      {localizeExportCompatWarning(compatWarnings[0]!, locale)}
                    </span>
                  </div>
                )}
              </div>

              {/* Typography (P1: Vertical RL, OpenType Features, Variable Weight, Font Substitution) */}
              {primary.type === 'TEXT' && (
                <div className="vec-panel-section">
                  <div className="vec-section-title">
                    <span>{t('inspector.text')}</span>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <textarea
                      className="vec-textarea"
                      aria-label={t('inspector.textContent')}
                      value={(primary as TextNode).rawText}
                      onChange={(e) => {
                        const textNode = primary as TextNode;
                        const nextText = e.target.value;
                        const baseRun = textNode.runs[0] ?? {
                          start: 0,
                          end: nextText.length,
                          fontFamily: 'Inter',
                          fontWeight: 400,
                          fontStyle: 'normal' as const,
                          fontSize: 20,
                          lineHeight: { unit: 'AUTO' as const, value: 0 },
                          letterSpacing: { unit: 'PIXELS' as const, value: 0 },
                        };
                        dispatchTx(
                          [
                            {
                              op: 'update_node',
                              nodeId: textNode.id,
                              patch: {
                                rawText: nextText,
                                runs: [
                                  {
                                    ...baseRun,
                                    start: 0,
                                    end: nextText.length,
                                  },
                                ],
                              },
                            },
                          ],
                          'Edit Text Content'
                        );
                      }}
                    />
                    {(() => {
                      const textNode = primary as TextNode;
                      const currentFont =
                        textNode.runs[0]?.fontFamily ??
                        (locale === 'zh-CN' ? 'Microsoft YaHei' : 'Inter');
                      const allFonts = Array.from(
                        new Set([currentFont, ...systemFonts])
                      );
                      const q = fontSearch.trim().toLowerCase();
                      const filteredFonts = q
                        ? allFonts.filter((f) => {
                            if (f === currentFont) return true;
                            const label = formatFontOptionLabel(f, locale).toLowerCase();
                            return (
                              f.toLowerCase().includes(q) || label.includes(q)
                            );
                          })
                        : allFonts;
                      const cjkFonts = filteredFonts.filter(isCjkFontFamily);
                      const otherFonts = filteredFonts.filter(
                        (f) => !isCjkFontFamily(f)
                      );
                      return (
                        <div
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 4,
                          }}
                        >
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 4,
                            }}
                          >
                            <input
                              className="vec-input"
                              style={{ flex: 1, fontSize: 11 }}
                              aria-label={t('inspector.fontSearchPlaceholder')}
                              placeholder={t('inspector.fontSearchPlaceholder')}
                              value={fontSearch}
                              onChange={(e) => setFontSearch(e.target.value)}
                            />
                            <span
                              className="tabular-nums"
                              style={{
                                fontSize: 10,
                                color: 'var(--text-muted)',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {t('inspector.fontCount', {
                                count: allFonts.length,
                              })}
                            </span>
                          </div>
                          <select
                            className="vec-select"
                            aria-label={t('inspector.fontFamily')}
                            value={currentFont}
                            onChange={(e) => {
                              const nextFamily = e.target.value;
                              const runs =
                                textNode.runs.length > 0
                                  ? textNode.runs.map((r) => ({
                                      ...r,
                                      fontFamily: nextFamily,
                                    }))
                                  : [
                                      {
                                        start: 0,
                                        end: textNode.rawText.length,
                                        fontFamily: nextFamily,
                                        fontWeight: 400,
                                        fontStyle: 'normal' as const,
                                        fontSize: 20,
                                        lineHeight: {
                                          unit: 'AUTO' as const,
                                          value: 0,
                                        },
                                        letterSpacing: {
                                          unit: 'PIXELS' as const,
                                          value: 0,
                                        },
                                      },
                                    ];
                              dispatchTx(
                                [
                                  {
                                    op: 'update_node',
                                    nodeId: textNode.id,
                                    patch: { runs },
                                  },
                                ],
                                'Change Font Family'
                              );
                            }}
                          >
                            {cjkFonts.length > 0 && (
                              <optgroup label={t('inspector.fontGroupCjk')}>
                                {cjkFonts.map((f) => (
                                  <option
                                    key={f}
                                    value={f}
                                    style={{ fontFamily: `"${f}", sans-serif` }}
                                  >
                                    {formatFontOptionLabel(f, locale)}
                                  </option>
                                ))}
                              </optgroup>
                            )}
                            {otherFonts.length > 0 && (
                              <optgroup label={t('inspector.fontGroupOther')}>
                                {otherFonts.map((f) => (
                                  <option
                                    key={f}
                                    value={f}
                                    style={{ fontFamily: `"${f}", sans-serif` }}
                                  >
                                    {formatFontOptionLabel(f, locale)}
                                  </option>
                                ))}
                              </optgroup>
                            )}
                          </select>
                        </div>
                      );
                    })()}
                    <div className="vec-grid-3">
                      <NumericExprInput
                        label={t('inspector.fontSize')}
                        min={4}
                        max={512}
                        value={(primary as TextNode).runs[0]?.fontSize ?? 20}
                        onCommit={(fontSize) => {
                          const textNode = primary as TextNode;
                          const runs = textNode.runs.map((r) => ({
                            ...r,
                            fontSize: Math.max(4, fontSize),
                          }));
                          dispatchTx(
                            [
                              {
                                op: 'update_node',
                                nodeId: textNode.id,
                                patch: { runs },
                              },
                            ],
                            'Change Font Size'
                          );
                        }}
                      />
                      <select
                        className="vec-select"
                        aria-label={t('inspector.fontWeight')}
                        value={(primary as TextNode).runs[0]?.fontWeight ?? 400}
                        onChange={(e) => {
                          const textNode = primary as TextNode;
                          const weight = Number(e.target.value);
                          const runs = textNode.runs.map((r) => ({
                            ...r,
                            fontWeight: weight,
                            variableAxes: {
                              ...(r.variableAxes ?? {}),
                              wght: weight,
                            },
                          }));
                          dispatchTx(
                            [
                              {
                                op: 'update_node',
                                nodeId: textNode.id,
                                patch: { runs },
                              },
                            ],
                            'Change Font Weight'
                          );
                        }}
                      >
                        {[300, 400, 500, 600, 700, 800, 900].map((w) => (
                          <option key={w} value={w}>
                            {w}
                          </option>
                        ))}
                      </select>
                      <select
                        className="vec-select"
                        aria-label={t('inspector.textAlign')}
                        value={(primary as TextNode).textAlign}
                        onChange={(e) =>
                          dispatchTx(
                            [
                              {
                                op: 'update_node',
                                nodeId: primary.id,
                                patch: {
                                  textAlign: e.target
                                    .value as TextNode['textAlign'],
                                },
                              },
                            ],
                            'Change Text Align'
                          )
                        }
                      >
                        <option value="LEFT">
                          {t('inspector.textAlignOptions.LEFT')}
                        </option>
                        <option value="CENTER">
                          {t('inspector.textAlignOptions.CENTER')}
                        </option>
                        <option value="RIGHT">
                          {t('inspector.textAlignOptions.RIGHT')}
                        </option>
                        <option value="JUSTIFY">
                          {t('inspector.textAlignOptions.JUSTIFY')}
                        </option>
                      </select>
                    </div>

                    {/* Writing Mode (Horizontal vs Vertical RL) */}
                    <div className="vec-grid-2">
                      <select
                        className="vec-select"
                        aria-label={t('inspector.writingMode')}
                        value={(primary as TextNode).writingMode}
                        onChange={(e) =>
                          dispatchTx(
                            [
                              {
                                op: 'update_node',
                                nodeId: primary.id,
                                patch: {
                                  writingMode: e.target
                                    .value as TextNode['writingMode'],
                                },
                              },
                            ],
                            'Change Writing Mode'
                          )
                        }
                      >
                        <option value="HORIZONTAL_TB">
                          {t('inspector.horizontalTb')}
                        </option>
                        <option value="VERTICAL_RL">
                          {t('inspector.verticalRl')}
                        </option>
                      </select>

                      <NumericExprInput
                        label={t('inspector.variableWeight')}
                        min={100}
                        max={900}
                        step={10}
                        precision={0}
                        value={
                          (primary as TextNode).runs[0]?.variableAxes?.wght ??
                          (primary as TextNode).runs[0]?.fontWeight ??
                          400
                        }
                        onCommit={(wght) => {
                          const textNode = primary as TextNode;
                          const clamped = Math.max(100, Math.min(900, Math.round(wght)));
                          const runs = textNode.runs.map((r) => ({
                            ...r,
                            fontWeight: clamped,
                            variableAxes: {
                              ...(r.variableAxes ?? {}),
                              wght: clamped,
                            },
                          }));
                          dispatchTx(
                            [
                              {
                                op: 'update_node',
                                nodeId: textNode.id,
                                patch: { runs },
                              },
                            ],
                            'Adjust Variable Weight'
                          );
                        }}
                      />
                    </div>

                    {/* OpenType features */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                      <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                        {t('inspector.openTypeFeatures')}
                      </span>
                      {(['liga', 'kern', 'tnum', 'smcp'] as const).map((feat) => {
                        const textNode = primary as TextNode;
                        const active = Boolean(
                          textNode.runs[0]?.openTypeFeatures?.[feat]
                        );
                        return (
                          <button
                            key={feat}
                            type="button"
                            className={`vec-btn vec-btn-outline vec-btn-sm ${active ? 'is-active' : ''}`}
                            style={{ fontFamily: 'var(--font-mono)', fontSize: 9 }}
                            title={t(`inspector.openTypeTooltips.${feat}`)}
                            onClick={() => {
                              const runs = textNode.runs.map((r) => ({
                                ...r,
                                openTypeFeatures: {
                                  ...(r.openTypeFeatures ?? {}),
                                  [feat]: !active,
                                },
                              }));
                              dispatchTx(
                                [
                                  {
                                    op: 'update_node',
                                    nodeId: textNode.id,
                                    patch: { runs },
                                  },
                                ],
                                `Toggle OpenType ${feat}`
                              );
                            }}
                          >
                            {feat}
                          </button>
                        );
                      })}
                    </div>

                    {/* Font Substitution when missing or manual override */}
                    {((primary as TextNode).missingFonts?.length ?? 0) > 0 && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span style={{ fontSize: 10, color: 'var(--status-warn)' }}>
                          {t('inspector.fontReplacement')}
                        </span>
                        <select
                          className="vec-select"
                          value={
                            (primary as TextNode).fontReplacements?.[
                              (primary as TextNode).missingFonts![0]!
                            ] ?? systemFonts[0] ?? 'Inter'
                          }
                          onChange={(e) => {
                            const textNode = primary as TextNode;
                            const missing = textNode.missingFonts![0]!;
                            dispatchTx(
                              [
                                {
                                  op: 'update_node',
                                  nodeId: textNode.id,
                                  patch: {
                                    fontReplacements: {
                                      ...(textNode.fontReplacements ?? {}),
                                      [missing]: e.target.value,
                                    },
                                  },
                                },
                              ],
                              'Substitute Missing Font'
                            );
                          }}
                        >
                          {systemFonts.map((f) => (
                            <option key={f} value={f}>
                              {f}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Experimental Typography (12 modes) */}
              {primary.type === 'TEXT' && (
                <ExperimentalTypeSection node={primary as TextNode} />
              )}

              {/* Image Adjustments & Print Textures (13 kinds) */}
              <ImageAndPrintPanel node={primary} />

              {/* Quick Export */}
              <ExportQuickSection hasSelection={true} />
            </>
          )}
        </div>
      </aside>
    </>
  );
};
