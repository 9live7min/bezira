import { describe, expect, it } from 'vitest';
import { COLOR_MANAGEMENT_CAPABILITIES } from '@vector/effects';
import { i18n } from '../i18n/index.js';
import { i18nResources } from '../i18n/resources.js';
import {
  matchesTemplateCategory,
  type TemplateManifestItem,
} from '../panels/templates/TemplateGalleryModal.js';
import { useEditorStore, type EditorTool } from '../store/editor-store.js';

function collectLeafKeys(obj: Record<string, unknown>, prefix = ''): string[] {
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      keys.push(...collectLeafKeys(v as Record<string, unknown>, full));
    } else {
      keys.push(full);
    }
  }
  return keys.sort();
}

describe('UI Localization Parity & Polish Verification', () => {
  it('maintains 100% recursive key parity between en-US and zh-CN i18n resources', () => {
    const enKeys = collectLeafKeys(
      i18nResources['en-US'].translation as unknown as Record<string, unknown>
    );
    const zhKeys = collectLeafKeys(
      i18nResources['zh-CN'].translation as unknown as Record<string, unknown>
    );

    expect(enKeys).toEqual(zhKeys);
    expect(enKeys.length).toBeGreaterThan(250);
  });

  it('provides localized status tool hints for every EditorTool and PATH_EDIT in EN & ZH', () => {
    const tools: EditorTool[] = [
      'SELECT',
      'FRAME',
      'RECTANGLE',
      'ELLIPSE',
      'POLYGON',
      'STAR',
      'LINE',
      'ARROW',
      'PEN',
      'PENCIL',
      'TEXT',
      'EYEDROPPER',
      'HAND',
      'ZOOM',
    ];

    for (const tool of [...tools, 'PATH_EDIT'] as const) {
      const enHint = i18nResources['en-US'].translation.status.toolHints[tool];
      const zhHint = i18nResources['zh-CN'].translation.status.toolHints[tool];
      expect(enHint.length).toBeGreaterThan(8);
      expect(zhHint.length).toBeGreaterThan(4);
      expect(/[\u4e00-\u9fff]/.test(zhHint)).toBe(true);
    }
  });

  it('provides Chinese translations for COLOR_MANAGEMENT_CAPABILITIES', () => {
    expect(COLOR_MANAGEMENT_CAPABILITIES.supportedZh).toHaveLength(
      COLOR_MANAGEMENT_CAPABILITIES.supported.length
    );
    expect(COLOR_MANAGEMENT_CAPABILITIES.unsupportedZh).toHaveLength(
      COLOR_MANAGEMENT_CAPABILITIES.unsupported.length
    );
    expect(
      COLOR_MANAGEMENT_CAPABILITIES.supportedZh.every((s) =>
        /[\u4e00-\u9fff]/.test(s)
      )
    ).toBe(true);
    expect(
      COLOR_MANAGEMENT_CAPABILITIES.unsupportedZh.every((s) =>
        /[\u4e00-\u9fff]/.test(s)
      )
    ).toBe(true);
  });

  it('supports TemplateManifestItem descriptionZh & thumbnail and categorizes templates accurately', () => {
    const sample: TemplateManifestItem = {
      id: '01-swiss-grid',
      file: '01-swiss-grid.gfxproj',
      titleEn: 'Swiss International Grid Poster',
      titleZh: '瑞士国际网格海报',
      category: 'Poster & Print',
      description: 'Asymmetric Swiss modular grid poster.',
      descriptionZh: '不对称瑞士网格海报，包含自动布局与 6 列布局网格。',
      thumbnail: 'thumbs/01-swiss-grid.png',
      features: ['Auto Layout', 'LayoutGrid'],
      artboardCount: 1,
      pageCount: 1,
      nodeCount: 26,
      dimensions: { width: 800, height: 1131, units: 'px' },
    };

    expect(sample.thumbnail).toBe('thumbs/01-swiss-grid.png');
    expect(sample.descriptionZh).toContain('瑞士网格');
    expect(matchesTemplateCategory(sample, 'All')).toBe(true);
    expect(matchesTemplateCategory(sample, 'Poster')).toBe(true);
    expect(matchesTemplateCategory(sample, 'Print')).toBe(true);
    expect(matchesTemplateCategory(sample, 'UI')).toBe(false);

    // Every built-in card category has a zh-CN label
    const zhCardCats = i18nResources['zh-CN'].translation.templates.cardCategories;
    expect(zhCardCats['Poster & Print']).toBe('海报与印刷');
    expect(zhCardCats['UI & Design Systems']).toBe('UI 与设计系统');
    expect(zhCardCats['Procedural & Generative']).toBe('程序化与生成艺术');
  });

  it('switches locale cleanly between zh-CN and en-US via useEditorStore', () => {
    const store = useEditorStore.getState();
    const prev = store.locale;

    store.setLocale('zh-CN');
    expect(useEditorStore.getState().locale).toBe('zh-CN');
    expect(i18n.t('inspector.blendModes.MULTIPLY', { lng: 'zh-CN' })).toBe(
      '正片叠底'
    );
    expect(i18n.t('inspector.effectTypes.DROP_SHADOW', { lng: 'zh-CN' })).toBe(
      '投影'
    );
    expect(i18n.t('exploration.customGenerator', { lng: 'zh-CN' })).toBe(
      '自定义生成器'
    );

    store.setLocale('en-US');
    expect(useEditorStore.getState().locale).toBe('en-US');
    expect(i18n.t('inspector.blendModes.MULTIPLY', { lng: 'en-US' })).toBe(
      'Multiply'
    );
    expect(i18n.t('inspector.effectTypes.DROP_SHADOW', { lng: 'en-US' })).toBe(
      'Drop Shadow'
    );

    store.setLocale(prev);
  });
});
