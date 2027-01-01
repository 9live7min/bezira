import React from 'react';
import { useTranslation } from 'react-i18next';
import { Dices, Sparkles } from 'lucide-react';
import type { ExperimentalTypeSpec, TextNode } from '@vector/core-doc';
import {
  EXPERIMENTAL_TYPE_MODES,
  type ExperimentalTypeMode,
} from '@vector/typography';
import { NumericExprInput } from '../../components/NumericExprInput.js';
import { useEditorStore } from '../../store/editor-store.js';

function getDefaultModeParams(
  mode: ExperimentalTypeMode
): Record<string, number | string | boolean> {
  switch (mode) {
    case 'radialArray':
      return {
        radius: 120,
        rings: 1,
        startAngleDeg: -90,
        sweepDeg: 360,
        alignTangent: true,
        radialSpoke: false,
      };
    case 'wave':
      return {
        amplitude: 24,
        frequency: 0.035,
        phase: 0,
        rotateToTangent: true,
      };
    case 'grid':
      return {
        columns: 6,
        colSpacing: 28,
        rowSpacing: 32,
        centerInCell: true,
      };
    case 'trackingGradient':
      return { startTracking: -2, endTracking: 24, easing: 'linear' };
    case 'sizeGradient':
      return { startScale: 0.6, endScale: 2.0, baselineAlign: 'BASELINE' };
    case 'randomJitter':
      return {
        jitterX: 8,
        jitterY: 10,
        jitterAngleDeg: 18,
        jitterScale: 0.25,
      };
    case 'density':
      return {
        pattern: 'wave',
        minSpacing: 0.45,
        maxSpacing: 2.0,
        minOpacity: 0.25,
        maxOpacity: 1,
      };
    case 'slice':
      return { slices: 4, offsetX: 14, offsetY: 0, axis: 'HORIZONTAL' };
    case 'stagger':
      return { offsetX: 0, offsetY: 12, groupSize: 1 };
    case 'contourWarp':
      return { warpKind: 'bulge', intensity: 0.65, radius: 140 };
    case 'pathFill':
      return { shape: 'circle', padding: 6, lineSpacing: 1.2, repeat: false };
    case 'flowField':
      return {
        frequency: 0.015,
        curlStrength: 0.8,
        turbulence: 3.14,
        rotateToFlow: true,
      };
  }
}

export const ExperimentalTypeSection: React.FC<{ node: TextNode }> = ({
  node,
}) => {
  const { t } = useTranslation();
  const setExperimentalTypography = useEditorStore(
    (s) => s.setExperimentalTypography
  );

  const spec = node.experimental;

  const updateSpec = (patch: Partial<ExperimentalTypeSpec>) => {
    const base: ExperimentalTypeSpec = spec ?? {
      mode: 'wave',
      seed: 1337,
      params: getDefaultModeParams('wave'),
    };
    setExperimentalTypography(node.id, {
      ...base,
      ...patch,
    });
  };

  const updateParam = (key: string, val: number | string | boolean) => {
    if (!spec) return;
    setExperimentalTypography(node.id, {
      ...spec,
      params: { ...spec.params, [key]: val },
    });
  };

  const numVal = (key: string, def: number) => {
    const raw = spec?.params[key];
    return typeof raw === 'number' ? raw : def;
  };
  const strVal = (key: string, def: string) => {
    const raw = spec?.params[key];
    return typeof raw === 'string' ? raw : def;
  };
  const boolVal = (key: string, def: boolean) => {
    const raw = spec?.params[key];
    return typeof raw === 'boolean' ? raw : def;
  };

  return (
    <div className="vec-panel-section" data-testid="experimental-type-section">
      <div className="vec-section-title">
        <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          <Sparkles size={11} color="var(--accent)" />
          {t('experimentalType.title')}
        </span>
        <button
          type="button"
          className={`vec-btn vec-btn-outline vec-btn-sm ${spec ? 'is-active' : ''}`}
          onClick={() => {
            if (spec) {
              setExperimentalTypography(node.id, undefined);
            } else {
              setExperimentalTypography(node.id, {
                mode: 'wave',
                seed: 1337,
                params: getDefaultModeParams('wave'),
              });
            }
          }}
          data-testid="btn-toggle-experimental-type"
        >
          {spec ? t('experimentalType.disable') : t('experimentalType.enable')}
        </button>
      </div>

      {spec && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <select
            className="vec-select"
            aria-label={t('experimentalType.mode')}
            value={spec.mode}
            onChange={(e) => {
              const mode = e.target.value as ExperimentalTypeMode;
              setExperimentalTypography(node.id, {
                mode,
                seed: spec.seed,
                params: getDefaultModeParams(mode),
              });
            }}
            data-testid="select-experimental-type-mode"
          >
            {EXPERIMENTAL_TYPE_MODES.map((m) => (
              <option key={m} value={m}>
                {t(`experimentalType.modes.${m}`)}
              </option>
            ))}
          </select>

          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <div style={{ flex: 1 }}>
              <NumericExprInput
                label={t('experimentalType.seed')}
                precision={0}
                value={spec.seed}
                onCommit={(seed) => updateSpec({ seed: Math.round(seed) })}
              />
            </div>
            <button
              type="button"
              className="vec-btn vec-btn-outline vec-btn-icon"
              title={t('procedural.randomizeSeed')}
              onClick={() =>
                updateSpec({ seed: Math.floor(Math.random() * 99999) + 1 })
              }
            >
              <Dices size={12} />
            </button>
          </div>

          {spec.mode === 'radialArray' && (
            <div className="vec-grid-2">
              <NumericExprInput
                label={t('experimentalType.params.radius')}
                title={t('experimentalType.params.radiusTitle')}
                min={10}
                value={numVal('radius', 120)}
                onCommit={(v) => updateParam('radius', Math.max(10, v))}
              />
              <NumericExprInput
                label={t('experimentalType.params.rings')}
                min={1}
                precision={0}
                value={numVal('rings', 1)}
                onCommit={(v) => updateParam('rings', Math.max(1, Math.round(v)))}
              />
              <NumericExprInput
                label={t('experimentalType.params.startAngle')}
                value={numVal('startAngleDeg', -90)}
                onCommit={(v) => updateParam('startAngleDeg', v)}
              />
              <NumericExprInput
                label={t('experimentalType.params.sweepAngle')}
                value={numVal('sweepDeg', 360)}
                onCommit={(v) => updateParam('sweepDeg', v)}
              />
            </div>
          )}

          {spec.mode === 'wave' && (
            <div className="vec-grid-2">
              <NumericExprInput
                label={t('experimentalType.params.amplitude')}
                title={t('experimentalType.params.amplitudeTitle')}
                value={numVal('amplitude', 24)}
                onCommit={(v) => updateParam('amplitude', v)}
              />
              <NumericExprInput
                label={t('experimentalType.params.frequency')}
                title={t('experimentalType.params.frequencyTitle')}
                step={0.005}
                value={numVal('frequency', 0.035)}
                onCommit={(v) => updateParam('frequency', v)}
              />
              <NumericExprInput
                label={t('experimentalType.params.phase')}
                step={0.2}
                value={numVal('phase', 0)}
                onCommit={(v) => updateParam('phase', v)}
              />
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10 }}>
                <input
                  type="checkbox"
                  checked={boolVal('rotateToTangent', true)}
                  onChange={(e) => updateParam('rotateToTangent', e.target.checked)}
                />
                <span>{t('experimentalType.params.tangent')}</span>
              </label>
            </div>
          )}

          {spec.mode === 'grid' && (
            <div className="vec-grid-3">
              <NumericExprInput
                label={t('experimentalType.params.columns')}
                min={1}
                precision={0}
                value={numVal('columns', 6)}
                onCommit={(v) => updateParam('columns', Math.max(1, Math.round(v)))}
              />
              <NumericExprInput
                label={t('experimentalType.params.colSpacing')}
                min={4}
                value={numVal('colSpacing', 28)}
                onCommit={(v) => updateParam('colSpacing', Math.max(4, v))}
              />
              <NumericExprInput
                label={t('experimentalType.params.rowSpacing')}
                min={4}
                value={numVal('rowSpacing', 32)}
                onCommit={(v) => updateParam('rowSpacing', Math.max(4, v))}
              />
            </div>
          )}

          {spec.mode === 'trackingGradient' && (
            <div className="vec-grid-3">
              <NumericExprInput
                label={t('experimentalType.params.start')}
                value={numVal('startTracking', -2)}
                onCommit={(v) => updateParam('startTracking', v)}
              />
              <NumericExprInput
                label={t('experimentalType.params.end')}
                value={numVal('endTracking', 24)}
                onCommit={(v) => updateParam('endTracking', v)}
              />
              <select
                className="vec-select"
                value={strVal('easing', 'linear')}
                onChange={(e) => updateParam('easing', e.target.value)}
              >
                <option value="linear">
                  {t('experimentalType.options.linear')}
                </option>
                <option value="easeIn">
                  {t('experimentalType.options.easeIn')}
                </option>
                <option value="easeOut">
                  {t('experimentalType.options.easeOut')}
                </option>
              </select>
            </div>
          )}

          {spec.mode === 'sizeGradient' && (
            <div className="vec-grid-3">
              <NumericExprInput
                label={t('experimentalType.params.scaleStart')}
                min={0.1}
                step={0.1}
                value={numVal('startScale', 0.6)}
                onCommit={(v) => updateParam('startScale', Math.max(0.1, v))}
              />
              <NumericExprInput
                label={t('experimentalType.params.scaleEnd')}
                min={0.1}
                step={0.1}
                value={numVal('endScale', 2)}
                onCommit={(v) => updateParam('endScale', Math.max(0.1, v))}
              />
              <select
                className="vec-select"
                value={strVal('baselineAlign', 'BASELINE')}
                onChange={(e) => updateParam('baselineAlign', e.target.value)}
              >
                <option value="BASELINE">
                  {t('experimentalType.options.baseline')}
                </option>
                <option value="CENTER">
                  {t('experimentalType.options.center')}
                </option>
                <option value="TOP">
                  {t('experimentalType.options.top')}
                </option>
              </select>
            </div>
          )}

          {spec.mode === 'randomJitter' && (
            <div className="vec-grid-2">
              <NumericExprInput
                label={t('experimentalType.params.jitterX')}
                value={numVal('jitterX', 8)}
                onCommit={(v) => updateParam('jitterX', v)}
              />
              <NumericExprInput
                label={t('experimentalType.params.jitterY')}
                value={numVal('jitterY', 10)}
                onCommit={(v) => updateParam('jitterY', v)}
              />
              <NumericExprInput
                label={t('experimentalType.params.jitterRot')}
                value={numVal('jitterAngleDeg', 18)}
                onCommit={(v) => updateParam('jitterAngleDeg', v)}
              />
              <NumericExprInput
                label={t('experimentalType.params.jitterScale')}
                step={0.05}
                value={numVal('jitterScale', 0.25)}
                onCommit={(v) => updateParam('jitterScale', v)}
              />
            </div>
          )}

          {spec.mode === 'density' && (
            <div className="vec-grid-2">
              <select
                className="vec-select"
                value={strVal('pattern', 'wave')}
                onChange={(e) => updateParam('pattern', e.target.value)}
              >
                <option value="wave">
                  {t('experimentalType.options.wave')}
                </option>
                <option value="linear">
                  {t('experimentalType.options.linear')}
                </option>
                <option value="centerPeak">
                  {t('experimentalType.options.centerPeak')}
                </option>
                <option value="noise">
                  {t('experimentalType.options.noise')}
                </option>
              </select>
              <NumericExprInput
                label={t('experimentalType.params.minSpacing')}
                step={0.05}
                value={numVal('minSpacing', 0.45)}
                onCommit={(v) => updateParam('minSpacing', v)}
              />
              <NumericExprInput
                label={t('experimentalType.params.maxSpacing')}
                step={0.1}
                value={numVal('maxSpacing', 2)}
                onCommit={(v) => updateParam('maxSpacing', v)}
              />
              <NumericExprInput
                label={t('experimentalType.params.minOpacity')}
                min={0}
                max={1}
                step={0.05}
                value={numVal('minOpacity', 0.25)}
                onCommit={(v) => updateParam('minOpacity', v)}
              />
            </div>
          )}

          {spec.mode === 'slice' && (
            <div className="vec-grid-2">
              <NumericExprInput
                label={t('experimentalType.params.slices')}
                min={2}
                precision={0}
                value={numVal('slices', 4)}
                onCommit={(v) => updateParam('slices', Math.max(2, Math.round(v)))}
              />
              <select
                className="vec-select"
                value={strVal('axis', 'HORIZONTAL')}
                onChange={(e) => updateParam('axis', e.target.value)}
              >
                <option value="HORIZONTAL">
                  {t('experimentalType.options.horizontal')}
                </option>
                <option value="VERTICAL">
                  {t('experimentalType.options.vertical')}
                </option>
              </select>
              <NumericExprInput
                label={t('experimentalType.params.shiftX')}
                value={numVal('offsetX', 14)}
                onCommit={(v) => updateParam('offsetX', v)}
              />
              <NumericExprInput
                label={t('experimentalType.params.shiftY')}
                value={numVal('offsetY', 0)}
                onCommit={(v) => updateParam('offsetY', v)}
              />
            </div>
          )}

          {spec.mode === 'stagger' && (
            <div className="vec-grid-3">
              <NumericExprInput
                label={t('experimentalType.params.offsetX')}
                value={numVal('offsetX', 0)}
                onCommit={(v) => updateParam('offsetX', v)}
              />
              <NumericExprInput
                label={t('experimentalType.params.offsetY')}
                value={numVal('offsetY', 12)}
                onCommit={(v) => updateParam('offsetY', v)}
              />
              <NumericExprInput
                label={t('experimentalType.params.groupSize')}
                min={1}
                precision={0}
                value={numVal('groupSize', 1)}
                onCommit={(v) => updateParam('groupSize', Math.max(1, Math.round(v)))}
              />
            </div>
          )}

          {spec.mode === 'contourWarp' && (
            <div className="vec-grid-3">
              <select
                className="vec-select"
                value={strVal('warpKind', 'bulge')}
                onChange={(e) => updateParam('warpKind', e.target.value)}
              >
                <option value="bulge">
                  {t('experimentalType.options.bulge')}
                </option>
                <option value="pinch">
                  {t('experimentalType.options.pinch')}
                </option>
                <option value="twist">
                  {t('experimentalType.options.twist')}
                </option>
                <option value="arc">
                  {t('experimentalType.options.arc')}
                </option>
              </select>
              <NumericExprInput
                label={t('experimentalType.params.intensity')}
                step={0.05}
                value={numVal('intensity', 0.65)}
                onCommit={(v) => updateParam('intensity', v)}
              />
              <NumericExprInput
                label={t('experimentalType.params.warpRadius')}
                min={20}
                value={numVal('radius', 140)}
                onCommit={(v) => updateParam('radius', Math.max(20, v))}
              />
            </div>
          )}

          {spec.mode === 'pathFill' && (
            <div className="vec-grid-2">
              <select
                className="vec-select"
                value={strVal('shape', 'circle')}
                onChange={(e) => updateParam('shape', e.target.value)}
              >
                <option value="circle">
                  {t('experimentalType.options.circle')}
                </option>
                <option value="rect">
                  {t('experimentalType.options.rect')}
                </option>
                <option value="diamond">
                  {t('experimentalType.options.diamond')}
                </option>
                <option value="triangle">
                  {t('experimentalType.options.triangle')}
                </option>
                <option value="polygon">
                  {t('experimentalType.options.polygon')}
                </option>
              </select>
              <NumericExprInput
                label={t('experimentalType.params.padding')}
                min={0}
                value={numVal('padding', 6)}
                onCommit={(v) => updateParam('padding', Math.max(0, v))}
              />
              <NumericExprInput
                label={t('experimentalType.params.lineSpacing')}
                min={0.8}
                step={0.05}
                value={numVal('lineSpacing', 1.2)}
                onCommit={(v) => updateParam('lineSpacing', Math.max(0.8, v))}
              />
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10 }}>
                <input
                  type="checkbox"
                  checked={boolVal('repeat', false)}
                  onChange={(e) => updateParam('repeat', e.target.checked)}
                />
                <span>{t('experimentalType.params.repeat')}</span>
              </label>
            </div>
          )}

          {spec.mode === 'flowField' && (
            <div className="vec-grid-2">
              <NumericExprInput
                label={t('experimentalType.params.frequency')}
                step={0.002}
                value={numVal('frequency', 0.015)}
                onCommit={(v) => updateParam('frequency', v)}
              />
              <NumericExprInput
                label={t('experimentalType.params.curl')}
                step={0.1}
                value={numVal('curlStrength', 0.8)}
                onCommit={(v) => updateParam('curlStrength', v)}
              />
              <NumericExprInput
                label={t('experimentalType.params.turbulence')}
                step={0.2}
                value={numVal('turbulence', 3.14)}
                onCommit={(v) => updateParam('turbulence', v)}
              />
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10 }}>
                <input
                  type="checkbox"
                  checked={boolVal('rotateToFlow', true)}
                  onChange={(e) => updateParam('rotateToFlow', e.target.checked)}
                />
                <span>{t('experimentalType.params.rotateToFlow')}</span>
              </label>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
