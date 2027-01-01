import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FolderOpen, Layers, LayoutGrid, Search, X } from 'lucide-react';
import { useEditorStore } from '../../store/editor-store.js';

export interface TemplateManifestItem {
  id: string;
  file: string;
  titleEn: string;
  titleZh: string;
  category: string;
  description: string;
  descriptionZh?: string;
  thumbnail?: string;
  features: string[];
  featuresZh?: string[];
  artboardCount: number;
  pageCount: number;
  nodeCount: number;
  dimensions: {
    width: number;
    height: number;
    units: string;
  };
}

export interface TemplateIndexResponse {
  version: string;
  count: number;
  templates: TemplateManifestItem[];
}

export type TemplateFilterCategory =
  | 'All'
  | 'Poster'
  | 'Procedural'
  | 'Typography'
  | 'UI'
  | 'Print';

const FILTER_CATEGORIES: readonly TemplateFilterCategory[] = [
  'All',
  'Poster',
  'Procedural',
  'Typography',
  'UI',
  'Print',
];

export function matchesTemplateCategory(
  item: TemplateManifestItem,
  cat: TemplateFilterCategory
): boolean {
  if (cat === 'All') return true;
  const hay = `${item.category} ${item.features.join(' ')} ${item.titleEn}`.toLowerCase();
  switch (cat) {
    case 'Poster':
      return hay.includes('poster') || hay.includes('music');
    case 'Procedural':
      return (
        hay.includes('procedural') ||
        hay.includes('generative') ||
        hay.includes('node_graph') ||
        hay.includes('experimental')
      );
    case 'Typography':
      return hay.includes('typograph') || hay.includes('editorial');
    case 'UI':
      return (
        hay.includes('ui') ||
        hay.includes('design systems') ||
        hay.includes('brand') ||
        hay.includes('marketing')
      );
    case 'Print':
      return (
        hay.includes('print') ||
        hay.includes('retro') ||
        hay.includes('blueprint') ||
        hay.includes('packaging') ||
        hay.includes('bleed') ||
        hay.includes('infographic')
      );
  }
}

export const TemplateGalleryModal: React.FC = () => {
  const { t } = useTranslation();
  const show = useEditorStore((s) => s.showTemplateGalleryModal);
  const setShow = useEditorStore((s) => s.setShowTemplateGalleryModal);
  const locale = useEditorStore((s) => s.locale);
  const openDocumentFromGfxProj = useEditorStore(
    (s) => s.openDocumentFromGfxProj
  );

  const [templates, setTemplates] = useState<TemplateManifestItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState<TemplateFilterCategory>('All');
  const [query, setQuery] = useState('');
  const [failedThumbs, setFailedThumbs] = useState<Set<string>>(
    () => new Set()
  );

  useEffect(() => {
    if (!show) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShow(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [show, setShow]);

  useEffect(() => {
    if (!show || templates.length > 0) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetch('./templates/index.json')
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as TemplateIndexResponse;
      })
      .then((json) => {
        if (!cancelled) {
          setTemplates(Array.isArray(json.templates) ? json.templates : []);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [show, templates.length]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return templates.filter((item) => {
      if (!matchesTemplateCategory(item, category)) return false;
      if (!q) return true;
      const localizedCat = t(`templates.cardCategories.${item.category}`, {
        defaultValue: item.category,
      }).toLowerCase();
      return (
        item.titleEn.toLowerCase().includes(q) ||
        item.titleZh.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        localizedCat.includes(q) ||
        item.description.toLowerCase().includes(q) ||
        (item.descriptionZh?.toLowerCase().includes(q) ?? false) ||
        item.features.some((f) => f.toLowerCase().includes(q)) ||
        (item.featuresZh?.some((f) => f.toLowerCase().includes(q)) ?? false)
      );
    });
  }, [templates, category, query, t]);

  if (!show) return null;

  const handleOpenTemplate = async (item: TemplateManifestItem) => {
    setLoadingId(item.id);
    setError(null);
    try {
      const res = await fetch(`./templates/${item.file}`);
      if (!res.ok) {
        throw new Error(`Failed to fetch template (${res.status})`);
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      openDocumentFromGfxProj(bytes, item.file);
      setShow(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingId(null);
    }
  };

  return (
    <div
      className="vec-modal-backdrop"
      style={{ paddingTop: '5vh' }}
      onClick={() => setShow(false)}
      data-testid="template-gallery-modal"
    >
      <div
        className="vec-explore-modal"
        style={{ width: 'min(1040px, calc(100vw - 40px))' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="vec-panel-header" style={{ height: 36, padding: '0 12px' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
            <LayoutGrid size={14} color="var(--accent)" />
            {t('templates.title')}
            <span className="vec-badge">{templates.length || 24}</span>
          </span>
          <button
            type="button"
            className="vec-btn vec-btn-icon vec-btn-sm"
            aria-label={t('actions.close')}
            title={t('actions.close')}
            onClick={() => setShow(false)}
          >
            <X size={14} />
          </button>
        </div>

        {/* Toolbar: Search + Categories */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '8px 12px',
            borderBottom: '1px solid var(--border-hairline)',
            background: 'var(--bg-panel)',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
            {FILTER_CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                className={`vec-btn vec-btn-sm ${category === cat ? 'vec-btn-primary' : 'vec-btn-soft'}`}
                onClick={() => setCategory(cat)}
                data-testid={`template-cat-${cat.toLowerCase()}`}
              >
                {t(`templates.categories.${cat}`)}
              </button>
            ))}
          </div>

          <div className="vec-search-wrap" style={{ width: 220 }}>
            <Search size={12} color="var(--text-muted)" />
            <input
              className="vec-search-input"
              placeholder={t('templates.searchPlaceholder')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button
                type="button"
                className="vec-btn vec-btn-icon"
                style={{ width: 16, height: 16 }}
                aria-label={t('actions.clearSearch')}
                title={t('actions.clearSearch')}
                onClick={() => setQuery('')}
              >
                <X size={10} />
              </button>
            )}
          </div>
        </div>

        {error && (
          <div className="vec-warn-badge" style={{ margin: '8px 12px 0' }}>
            {error}
          </div>
        )}

        {/* Template Grid */}
        <div
          className="vec-explore-grid"
          style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(228px, 1fr))' }}
        >
          {loading ? (
            <div style={{ gridColumn: '1 / -1', padding: 32, textAlign: 'center', color: 'var(--text-muted)' }}>
              {t('templates.loading')}
            </div>
          ) : filtered.length === 0 ? (
            <div style={{ gridColumn: '1 / -1', padding: 32, textAlign: 'center', color: 'var(--text-muted)' }}>
              {t('templates.empty')}
            </div>
          ) : (
            filtered.map((item) => {
              const title = locale === 'zh-CN' ? item.titleZh : item.titleEn;
              const description =
                locale === 'zh-CN' && item.descriptionZh
                  ? item.descriptionZh
                  : item.description;
              const featureTags =
                locale === 'zh-CN' && item.featuresZh && item.featuresZh.length > 0
                  ? item.featuresZh
                  : item.features;
              const categoryLabel =
                locale === 'zh-CN'
                  ? t(`templates.cardCategories.${item.category}`, {
                      defaultValue: item.category,
                    })
                  : item.category;
              const showThumb = Boolean(
                item.thumbnail && !failedThumbs.has(item.id)
              );
              const busy = loadingId === item.id;
              return (
                <div
                  key={item.id}
                  className="vec-explore-card vec-template-card"
                  style={{ padding: 10, gap: 6, justifyContent: 'space-between' }}
                  data-testid={`template-card-${item.id}`}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {showThumb && (
                      <div className="vec-template-thumb-wrap">
                        <img
                          src={`./templates/${item.thumbnail}`}
                          alt={title}
                          loading="lazy"
                          className="vec-template-thumb"
                          onError={() =>
                            setFailedThumbs((prev) => {
                              if (prev.has(item.id)) return prev;
                              const next = new Set(prev);
                              next.add(item.id);
                              return next;
                            })
                          }
                        />
                      </div>
                    )}

                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                      }}
                    >
                      <span className="vec-badge">{categoryLabel}</span>
                      <span
                        className="tabular-nums"
                        style={{
                          fontSize: 10,
                          color: 'var(--text-muted)',
                          fontFamily: 'var(--font-mono)',
                        }}
                      >
                        {item.dimensions.width}×{item.dimensions.height}
                        {item.dimensions.units}
                      </span>
                    </div>

                    <div>
                      <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-primary)' }}>
                        {title}
                      </div>
                    </div>

                    <div
                      style={{
                        fontSize: 10,
                        color: 'var(--text-secondary)',
                        lineHeight: 1.4,
                      }}
                    >
                      {description}
                    </div>

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                      {featureTags.map((f) => (
                        <span key={f} className="vec-template-tag">
                          {f}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      paddingTop: 6,
                      borderTop: '1px solid var(--border-hairline)',
                      marginTop: 4,
                    }}
                  >
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        fontSize: 10,
                        color: 'var(--text-muted)',
                      }}
                    >
                      <Layers size={11} />
                      {t('templates.counts', {
                        artboards: item.artboardCount,
                        nodes: item.nodeCount,
                      })}
                    </span>
                    <button
                      type="button"
                      className="vec-btn vec-btn-sm vec-template-open-btn"
                      disabled={busy}
                      onClick={() => void handleOpenTemplate(item)}
                      data-testid={`btn-open-template-${item.id}`}
                    >
                      <FolderOpen size={11} />
                      <span>
                        {busy ? t('templates.opening') : t('templates.openBtn')}
                      </span>
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
