/**
 * improvSummary — 本地即兴生成结果的状态栏摘要（AI / 本地面板共用）。
 *
 * 从 localImprovForm 抽出：两处显示同一份数据，避免各自漂移。
 * 摘要以 `plan` 为准：描述命中、字段溯源、残差、未消费意图、unsupported
 * 与 plan 告警都在这里统一重建，切换语言时只换文案不换数据。
 */

import type {
    ImprovFieldRecord,
    ImprovFieldSource,
    ImprovGenerationOptions,
    ImprovIntentFields,
    ImprovIntentGroupKey,
    ImprovPlan,
    LocalImprovResult,
    PracticeFocus,
} from '../../core/types/improv/index.ts';
import { IMPROV_INTENT_GROUP_KEYS } from '../../core/types/improv/index.ts';
import {
    formatChordSpec,
    formatProgression,
    limitResidualParts,
    matchGlobalPractice,
    unsupportedDescriptionText,
} from '../../core/utils/improv/index.ts';
import { t, type MessageKey } from '../../core/i18n/index.ts';

const PRACTICE_KEYS: Record<PracticeFocus, MessageKey | null> = {
    none: null,
    fretboard: 'improv.practice.fretboard',
    ear: 'improv.practice.ear',
    technique: 'improv.practice.technique',
    warmup: 'improv.practice.warmup',
};

const FRET_SOURCE_KEYS: Record<LocalImprovResult['options']['fretRangeSource'], MessageKey> = {
    explicit: 'improv.fretSource.explicit',
    fingering: 'improv.fretSource.fingering',
    practice: 'improv.fretSource.practice',
    style: 'improv.fretSource.style',
};

const SOURCE_KEYS: Record<ImprovFieldSource, MessageKey> = {
    local: 'improv.source.local',
    ai: 'improv.source.ai',
    derived: 'improv.source.derived',
    ui: 'improv.source.ui',
};

const FIELD_LABEL_KEYS: Record<string, MessageKey> = {
    numMeasures: 'improv.numMeasures',
    key: 'improv.key',
    scaleType: 'improv.scaleType',
    style: 'improv.style',
    density: 'improv.density',
    timeSignature: 'improv.timeSignature',
    fingering: 'improv.fingering',
    fretRange: 'improv.fretRange',
    progression: 'improv.progression',
    chordsPerMeasure: 'improv.chordsPerMeasure',
};

const GROUP_LABEL_KEYS: Record<ImprovIntentGroupKey, MessageKey> = {
    rhythm: 'improv.group.rhythm',
    dynamics: 'improv.group.dynamics',
    nonChordTones: 'improv.group.nonChordTones',
    phrase: 'improv.group.phrase',
};

const WARNING_KEYS: Record<ImprovPlan['warnings'][number]['code'], MessageKey> = {
    segmentOutOfRange: 'improv.warning.segmentOutOfRange',
    segmentClamped: 'improv.warning.segmentClamped',
    aiEvidenceDropped: 'improv.warning.aiEvidenceDropped',
    aiFieldDropped: 'improv.warning.aiFieldDropped',
    aiSegmentFieldUnsupported: 'improv.warning.aiSegmentFieldUnsupported',
};

/** 从实际和声计划反推展示用和弦，避免摘要显示未被采用的 progression */
export function harmonyLabel(result: LocalImprovResult): string {
    const measures = result.harmony.map(measure =>
        measure.segments
            .map(segment => formatChordSpec(segment.chord))
            .join('/'));
    const shown = measures.slice(0, 4).join(' → ');
    return measures.length > 4 ? `${shown} → …` : shown;
}

function isGroupKey(key: string): key is ImprovIntentGroupKey {
    return (IMPROV_INTENT_GROUP_KEYS as readonly string[]).includes(key);
}

function formatFieldValue(
    key: string,
    record: ImprovFieldRecord<unknown>,
): string {
    if (isGroupKey(key)) {
        const values = Object.values(record.value as Record<string, unknown>)
            .filter(value => value !== undefined)
            .map(value => Array.isArray(value)
                ? value.map(item => String(item)).join(t('improv.summary.valueSeparator'))
                : String(value));
        return values.join(t('improv.summary.valueSeparator'));
    }
    if (key === 'fretRange') {
        const range = record.value as { min: number; max: number };
        return t('improv.summary.fretRange', { min: range.min, max: range.max });
    }
    if (key === 'progression') {
        return formatProgression(record.value as Parameters<typeof formatProgression>[0]);
    }
    return String(record.value);
}

function provenanceText(
    fields: ImprovIntentFields,
    built: ImprovGenerationOptions,
): string {
    const items: string[] = [];
    // 被生成选项丢弃的顶层字段（如被 chart 覆盖的 progression）不按「已套用」展示
    const droppedTopLevel = droppedTopLevelPaths(built);
    let overflow = false;
    for (const [key, record] of Object.entries(fields) as [
        string,
        ImprovFieldRecord<unknown> | undefined,
    ][]) {
        if (!record || record.provenance.source === 'ui') continue;
        if (droppedTopLevel.has(key)) continue;
        if (items.length >= 5) {
            overflow = true;
            break;
        }
        const label = isGroupKey(key)
            ? t(GROUP_LABEL_KEYS[key])
            : t(FIELD_LABEL_KEYS[key] ?? 'improv.source.local');
        items.push(t('improv.summary.provenanceItem', {
            label,
            value: formatFieldValue(key, record),
            source: t(SOURCE_KEYS[record.provenance.source]),
        }));
    }
    if (items.length === 0) return '';
    return t('improv.summary.provenance', {
        items: items.join(t('improv.summary.itemSeparator'))
            + (overflow ? t('improv.summary.provenanceOverflow') : ''),
    });
}

function residualText(plan: ImprovPlan): string {
    if (plan.scan.residual.length === 0) return '';
    // 与 AI prompt 同一份截断函数：按完整分片保留，不切开某一片。
    const limited = limitResidualParts(plan.scan.residual.map(part => part.text));
    if (limited.text === '') return '';
    return t('improv.summary.residual', {
        text: limited.text
            + (limited.truncated ? t('improv.summary.residualMore') : ''),
    });
}

function pendingExtensionsText(fields: ImprovIntentFields): string {
    return IMPROV_INTENT_GROUP_KEYS.some(key => fields[key])
        ? t('improv.summary.extensionsPending')
        : '';
}

function isNonUi(fields: ImprovIntentFields): boolean {
    return Object.values(fields)
        .some(record => record !== undefined && record.provenance.source !== 'ui');
}

function droppedTopLevelPaths(built: ImprovGenerationOptions): Set<string> {
    return new Set(built.dropped
        .filter(field => !field.path.includes('.') && !field.path.startsWith('segments['))
        .map(field => field.path));
}

/**
 * 描述命中口径与真实生成一致：
 * - 只有 v1 真正可消费的字段（排除四组意图）才按「已套用」展示；
 * - chart 展开与最终结果里的非 none practice 也算已套用；
 * - 其余已识别内容（意图组、分段、分段内不支持项）统一说明 v1 不消费。
 */
function descriptionNote(
    description: string,
    plan: ImprovPlan,
    built: ImprovGenerationOptions,
    practice: LocalImprovResult['options']['practice'],
): string {
    if (description === '') return '';
    const droppedTopLevel = droppedTopLevelPaths(built);
    const applied = Object.entries(plan.fields).some(([key, record]) =>
        record !== undefined
        && record.provenance.source !== 'ui'
        && !isGroupKey(key)
        && !droppedTopLevel.has(key))
        || built.descriptionChartExpanded
        || practice !== 'none';
    if (applied) return t('improv.summary.descriptionApplied');

    const recognized = isNonUi(plan.fields)
        || plan.segments.some(segment => isNonUi(segment.fields))
        || plan.scan.unsupported.some(item => item.code === 'pieceLevelInSegment')
        || matchGlobalPractice(plan.scan) !== undefined;
    return recognized
        ? t('improv.summary.descriptionSegmentOnly')
        : t('improv.summary.descriptionMissed');
}

function unsupportedText(plan: ImprovPlan): string {
    const suppressCaged = plan.fields.fingering?.provenance.source === 'ai';
    const seen = new Set<string>();
    const messages: string[] = [];
    for (const item of plan.scan.unsupported) {
        if (seen.has(item.code)) continue;
        if (suppressCaged && item.code === 'caged') continue;
        seen.add(item.code);
        messages.push(unsupportedDescriptionText(item));
    }
    return messages.length > 0
        ? t('improv.summary.unsupported', {
            items: messages.join(t('improv.summary.warningSeparator')),
        })
        : '';
}

function warningText(plan: ImprovPlan, extraWarnings: readonly string[]): string {
    const seen = new Set<string>();
    const messages: string[] = [];
    for (const warning of plan.warnings) {
        if (seen.has(warning.code)) continue;
        seen.add(warning.code);
        messages.push(t(WARNING_KEYS[warning.code]));
    }
    messages.push(...extraWarnings);
    return messages.length > 0
        ? t('improv.summary.warnings', {
            warnings: messages.join(t('improv.summary.warningSeparator')),
        })
        : '';
}

/**
 * @param description 用户原始描述；只用于判断是否展示「已套用/未命中」
 * @param plan        最终合并计划（含 scan 与字段溯源）
 * @param built       由计划算出的生成选项；摘要不重算，避免两套口径
 * @param extraWarnings AI 原文 unsupported / pipeline 消息，保留生成时语言
 */
export function buildImprovSummary(
    result: LocalImprovResult,
    seed: number,
    description: string,
    plan: ImprovPlan,
    built: ImprovGenerationOptions,
    extraWarnings: readonly string[] = [],
): string {
    const sounding = result.notes.filter(note => !note.isRest).length;
    const descriptionText = descriptionNote(description, plan, built, result.options.practice);
    const chords = harmonyLabel(result);
    const maxSegments = result.harmony.reduce(
        (max, measure) => Math.max(max, measure.segments.length), 0,
    );
    const { options } = result;
    const fretLabel = options.fretRange
        ? t('improv.summary.fretRange', { min: options.fretRange.min, max: options.fretRange.max })
        : t('improv.summary.stylePosition');
    const fallbackLabel = options.fretRangeSource === 'practice'
        ? t('improv.summary.fallbackPractice')
        : t('improv.summary.fallbackStyle');
    const fingeringText = !options.fingering
        ? ''
        : options.fretRangeSource === 'fingering' || options.fretRangeSource === 'explicit'
            ? t('improv.summary.fingeringApplied', { fingering: options.fingering })
            : t('improv.summary.fingeringFallback', {
                fingering: options.fingering,
                source: fallbackLabel,
            });
    const practiceKey = PRACTICE_KEYS[options.practice];
    const practiceText = practiceKey
        ? t('improv.summary.practice', { focus: t(practiceKey) })
        : '';
    const sourceText = options.fretRangeSource !== 'style' && options.fretRange
        ? t('improv.summary.fretSource', { source: t(FRET_SOURCE_KEYS[options.fretRangeSource]) })
        : '';
    const dropped = built.dropped.length;
    const droppedText = dropped > 0
        ? t('improv.summary.droppedCount', { count: dropped })
        : '';
    const segmentsText = plan.segments.length > 0
        ? t('improv.summary.segmentCount', { count: plan.segments.length })
        : '';

    return t('improv.summary.headline', {
        notes: sounding,
        measures: options.numMeasures,
        key: options.key,
        scaleType: options.scaleType,
        style: options.style,
        timeSignature: options.timeSignature,
        fret: fretLabel,
    })
        + fingeringText + practiceText + sourceText
        + t('improv.summary.seed', { seed })
        + (chords ? t('improv.summary.chords', { chords }) : '')
        + (maxSegments > 1 ? t('improv.summary.chordsPerMeasure', { count: maxSegments }) : '')
        + descriptionText
        + provenanceText(plan.fields, built)
        + residualText(plan)
        + pendingExtensionsText(plan.fields)
        + droppedText
        + segmentsText
        + unsupportedText(plan)
        + warningText(plan, extraWarnings);
}
