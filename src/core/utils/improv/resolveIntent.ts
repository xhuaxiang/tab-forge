/**
 * resolveIntent — 把扫描结果、界面值与 AI 输出合并成 `ImprovPlan`，
 * 再收敛成生成器 v1 可消费的选项（纯函数）。
 *
 * 合并规则（同一作用域）：
 *   local 显式 > ai 显式 > local 派生 > ui
 *
 * 意图组按**子键**合并，不整组覆盖；证据仍按组汇总，子键来源放在
 * `subkeyProvenance` 里。新意图字段当前不进入 `ImprovOptions`，只作为
 * `extensions` / `segments` 透传，并在 `dropped` 里精确列出。
 *
 * 无 DOM / store / 网络。
 */

import { LOCAL_IMPROV_CONFIG } from '../../config.ts';
import type {
    ImprovAiField,
    ImprovAiIntentFields,
    ImprovBriefOptions,
    ImprovConflict,
    ImprovDescriptionScan,
    ImprovDroppedField,
    ImprovFieldRecord,
    ImprovFieldSource,
    ImprovGenerationOptions,
    ImprovIntentExtensions,
    ImprovIntentFields,
    ImprovIntentGroupKey,
    ImprovOptions,
    ImprovPlan,
    ImprovPlanWarning,
    ImprovPlanWarningCode,
    ImprovSegmentScopeSpec,
    PracticeFocus,
    ResolvedImprovSegment,
} from '../../types/improv/index.ts';
import { IMPROV_INTENT_GROUP_KEYS } from '../../types/improv/index.ts';
import type { MessageKey } from '../../i18n/index.ts';
import { parseDescriptionChordChart } from './description.ts';
import { globalDescriptionText } from './descriptionScan.ts';
import { buildChordChart, chordChartFromBars } from './progression.ts';
import {
    sanitizeChordsPerMeasure as sanitizeChordsPerMeasureValue,
    sanitizeDensity as sanitizeDensityValue,
    sanitizeDynamics as sanitizeDynamicsValue,
    sanitizeFingering as sanitizeFingeringValue,
    sanitizeFretRange as sanitizeFretRangeValue,
    sanitizeKey as sanitizeKeyValue,
    sanitizeNonChordTones as sanitizeNonChordTonesValue,
    sanitizeNumMeasures as sanitizeNumMeasuresValue,
    sanitizePhrase as sanitizePhraseValue,
    sanitizeProgression as sanitizeProgressionValue,
    sanitizeRhythm as sanitizeRhythmValue,
    sanitizeScaleType as sanitizeScaleTypeValue,
    sanitizeStyle as sanitizeStyleValue,
    sanitizeTimeSignature as sanitizeTimeSignatureValue,
} from './intentValidation.ts';
import {
    INTENT_GROUP_SUBKEYS,
    INTENT_SCALAR_FIELD_KEYS,
    isSegmentableFieldKey,
    setIntentField,
} from './intentFields.ts';
import type { IntentFieldKey } from './intentFields.ts';
import { findResidualEvidence } from './residualEvidence.ts';

// ============================================================
// 公开输入
// ============================================================

export interface ResolveImprovPlanInput {
    scan: ImprovDescriptionScan;
    /** 界面当前值（最低优先级） */
    base?: Partial<ImprovBriefOptions>;
    /** AI 对残差的识别结果 */
    ai?: ImprovAiIntentFields;
}

export interface BuildGenerationOptionsInput {
    plan: ImprovPlan;
    /** 扫描结果；缺省用 plan.scan */
    scan?: ImprovDescriptionScan;
    /** 当前谱面/UI 的已解析上下文；plan 未给的字段沿用这里 */
    score?: Partial<ImprovOptions>;
    /** 固定种子（最高优先级） */
    seed?: number;
    /** 练习意图；不属于 plan 字段，由调用方按本地/AI 证据决定 */
    practice?: PracticeFocus;
    /** 调用方显式覆盖（最高优先级，仅 v1 字段） */
    overrides?: Partial<ImprovOptions>;
}

// ============================================================
// 合并基础
// ============================================================

type ImprovIntentFieldsKey = IntentFieldKey;

const SOURCE_RANK: Record<ImprovFieldSource, number> = {
    local: 3,
    ai: 2,
    derived: 1,
    ui: 0,
};

const GROUP_KEY_SET = new Set<string>(IMPROV_INTENT_GROUP_KEYS);

const GROUP_SUBKEYS = INTENT_GROUP_SUBKEYS;
const SCALAR_FIELD_KEYS = INTENT_SCALAR_FIELD_KEYS;

const WARNING_MESSAGE_KEYS: Record<ImprovPlanWarningCode, MessageKey> = {
    segmentOutOfRange: 'improv.plan.segmentOutOfRange',
    segmentClamped: 'improv.plan.segmentClamped',
    aiEvidenceDropped: 'improv.plan.aiEvidenceDropped',
    aiFieldDropped: 'improv.plan.aiFieldDropped',
    aiSegmentFieldUnsupported: 'improv.plan.aiSegmentFieldUnsupported',
};

function addWarning(
    warnings: ImprovPlanWarning[],
    code: ImprovPlanWarningCode,
    message: string,
    segmentId?: string,
): void {
    warnings.push({
        code,
        messageKey: WARNING_MESSAGE_KEYS[code],
        message,
        ...(segmentId ? { segmentId } : {}),
    });
}

function isGroupKey(key: ImprovIntentFieldsKey): key is ImprovIntentGroupKey {
    return GROUP_KEY_SET.has(key);
}

function rank(record: ImprovFieldRecord<unknown>): number {
    return SOURCE_RANK[record.provenance.source];
}

function pickHighest(
    candidates: readonly (ImprovFieldRecord<unknown> | undefined)[],
): ImprovFieldRecord<unknown> | undefined {
    let best: ImprovFieldRecord<unknown> | undefined;
    for (const candidate of candidates) {
        if (!candidate) continue;
        if (!best || rank(candidate) > rank(best)) best = candidate;
    }
    return best;
}

/**
 * 意图组按子键合并。
 *
 * `candidates` 按调用方语义排列：同优先级时靠前的胜出（例如分段字段
 * 应覆盖同来源的全局字段）。组级 provenance 取「贡献子键里优先级最高」
 * 的那条；每个子键的实际来源放在 `subkeyProvenance`。
 */
function mergeGroup<T extends object>(
    key: ImprovIntentGroupKey,
    candidates: readonly (ImprovFieldRecord<T> | undefined)[],
): ImprovFieldRecord<T> | undefined {
    const ordered = candidates
        .filter((candidate): candidate is ImprovFieldRecord<T> => candidate !== undefined)
        .map((candidate, index) => ({ candidate, index }))
        .sort((a, b) => rank(b.candidate) - rank(a.candidate) || a.index - b.index)
        .map(entry => entry.candidate);
    if (ordered.length === 0) return undefined;

    const value: Record<string, unknown> = {};
    const subkeyProvenance: Record<string, ImprovFieldRecord<T>['provenance']> = {};
    let contributor: ImprovFieldRecord<T> | undefined;

    for (const subkey of GROUP_SUBKEYS[key]) {
        for (const candidate of ordered) {
            const candidateValue = (candidate.value as Record<string, unknown>)[subkey];
            if (candidateValue === undefined) continue;
            value[subkey] = candidateValue;
            // 候选本身若已带该子键来源，继续沿用，避免整组来源覆盖子键。
            const candidateSubkey = candidate.subkeyProvenance as
                | Partial<Record<string, ImprovFieldRecord<T>['provenance']>>
                | undefined;
            subkeyProvenance[subkey] = candidateSubkey?.[subkey] ?? candidate.provenance;
            if (!contributor || rank(candidate) > rank(contributor)) {
                contributor = candidate;
            }
            break;
        }
    }

    if (Object.keys(value).length === 0) return undefined;
    return {
        value: value as T,
        provenance: contributor?.provenance ?? ordered[0].provenance,
        subkeyProvenance: subkeyProvenance as ImprovFieldRecord<T>['subkeyProvenance'],
    };
}

/** 按字段类型合并：组走子键合并，标量取优先级最高者 */
function resolveFields(
    candidates: readonly ImprovIntentFields[],
): ImprovIntentFields {
    const result: ImprovIntentFields = {};
    const present = candidates.filter(fields => fields !== undefined);

    for (const key of SCALAR_FIELD_KEYS) {
        const picked = pickHighest(present.map(
            fields => fields[key] as ImprovFieldRecord<unknown> | undefined,
        ));
        if (picked) setIntentField(result, key, picked);
    }

    const rhythm = mergeGroup('rhythm', present.map(fields => fields.rhythm));
    if (rhythm) result.rhythm = rhythm;
    const dynamics = mergeGroup('dynamics', present.map(fields => fields.dynamics));
    if (dynamics) result.dynamics = dynamics;
    const nonChordTones = mergeGroup(
        'nonChordTones',
        present.map(fields => fields.nonChordTones),
    );
    if (nonChordTones) result.nonChordTones = nonChordTones;
    const phrase = mergeGroup('phrase', present.map(fields => fields.phrase));
    if (phrase) result.phrase = phrase;

    return result;
}

/** lower 为底、higher 覆盖（同来源时 higher 胜出） */
function mergeFields(
    lower: ImprovIntentFields,
    higher: ImprovIntentFields,
): ImprovIntentFields {
    const result: ImprovIntentFields = { ...lower };
    for (const key of SCALAR_FIELD_KEYS) {
        if (higher[key]) setIntentField(result, key, higher[key]);
    }
    const rhythm = mergeGroup('rhythm', [higher.rhythm, lower.rhythm]);
    if (rhythm) result.rhythm = rhythm;
    const dynamics = mergeGroup('dynamics', [higher.dynamics, lower.dynamics]);
    if (dynamics) result.dynamics = dynamics;
    const nonChordTones = mergeGroup(
        'nonChordTones',
        [higher.nonChordTones, lower.nonChordTones],
    );
    if (nonChordTones) result.nonChordTones = nonChordTones;
    const phrase = mergeGroup('phrase', [higher.phrase, lower.phrase]);
    if (phrase) result.phrase = phrase;
    return result;
}

// ============================================================
// UI 值
// ============================================================

function baseToFields(base: Partial<ImprovBriefOptions> | undefined): ImprovIntentFields {
    const fields: ImprovIntentFields = {};
    if (!base) return fields;

    const record = <T>(value: T): ImprovFieldRecord<T> => ({
        value,
        provenance: { source: 'ui' },
    });

    if (base.numMeasures !== undefined) fields.numMeasures = record(base.numMeasures);
    if (base.key !== undefined) fields.key = record(base.key);
    if (base.scaleType !== undefined) fields.scaleType = record(base.scaleType);
    if (base.style !== undefined) fields.style = record(base.style);
    if (base.density !== undefined) fields.density = record(base.density);
    if (base.timeSignature !== undefined) fields.timeSignature = record(base.timeSignature);
    if (base.fingering !== undefined) fields.fingering = record(base.fingering);
    if (base.fretRange !== undefined) fields.fretRange = record(base.fretRange);
    if (base.progression !== undefined) fields.progression = record(base.progression);
    if (base.chordsPerMeasure !== undefined) {
        fields.chordsPerMeasure = record(base.chordsPerMeasure);
    }
    return fields;
}

// ============================================================
// AI 输出校验
// ============================================================

function makeAiRecord<T>(
    scan: ImprovDescriptionScan,
    field: ImprovAiField<T>,
    value: T,
    warnings: ImprovPlanWarning[],
    path: string,
): ImprovFieldRecord<T> | undefined {
    const location = findResidualEvidence(scan, field.evidence);
    if (!location) {
        addWarning(
            warnings,
            'aiEvidenceDropped',
            `${path}: evidence not found in residual`,
        );
        return undefined;
    }
    return {
        value,
        provenance: {
            source: 'ai',
            evidence: scan.text.slice(location.span.start, location.span.end),
            span: location.span,
            ...(location.segmentId ? { segmentId: location.segmentId } : {}),
        },
    };
}

function takeScalar<T>(
    scan: ImprovDescriptionScan,
    field: ImprovAiField<T> | undefined,
    path: string,
    warnings: ImprovPlanWarning[],
    accept: (value: unknown) => T | undefined,
): ImprovFieldRecord<T> | undefined {
    if (!field) return undefined;
    const value = accept(field.value);
    if (value === undefined) {
        addWarning(warnings, 'aiFieldDropped', `${path}: invalid AI value`);
        return undefined;
    }
    return makeAiRecord(scan, field, value, warnings, path);
}

function takeGroup<T>(
    scan: ImprovDescriptionScan,
    field: ImprovAiField<T> | undefined,
    path: string,
    warnings: ImprovPlanWarning[],
    accept: (value: unknown) => T | undefined,
): ImprovFieldRecord<T> | undefined {
    if (!field) return undefined;
    const value = accept(field.value);
    if (value === undefined) {
        addWarning(warnings, 'aiFieldDropped', `${path}: invalid AI value`);
        return undefined;
    }
    return makeAiRecord(scan, field, value, warnings, path);
}

interface SanitizedAi {
    /** 全局残差里的 AI 字段 */
    fields: ImprovIntentFields;
    /** 分段残差里的 AI 字段，按 segmentId 归位 */
    segmentFields: Map<string, ImprovIntentFields>;
}

function sanitizeAi(
    scan: ImprovDescriptionScan,
    ai: ImprovAiIntentFields | undefined,
    warnings: ImprovPlanWarning[],
): SanitizedAi {
    const fields: ImprovIntentFields = {};
    if (!ai) return { fields, segmentFields: new Map() };

    const numMeasures = takeScalar(
        scan, ai.numMeasures, 'numMeasures', warnings, sanitizeNumMeasuresValue,
    );
    if (numMeasures) fields.numMeasures = numMeasures;

    const key = takeScalar(scan, ai.key, 'key', warnings, sanitizeKeyValue);
    if (key) fields.key = key;

    const scaleType = takeScalar(
        scan, ai.scaleType, 'scaleType', warnings, sanitizeScaleTypeValue,
    );
    if (scaleType) fields.scaleType = scaleType;

    const style = takeScalar(scan, ai.style, 'style', warnings, sanitizeStyleValue);
    if (style) fields.style = style;

    const density = takeScalar(scan, ai.density, 'density', warnings, sanitizeDensityValue);
    if (density) fields.density = density;

    const timeSignature = takeScalar(
        scan,
        ai.timeSignature,
        'timeSignature',
        warnings,
        sanitizeTimeSignatureValue,
    );
    if (timeSignature) fields.timeSignature = timeSignature;

    const fingering = takeScalar(
        scan, ai.fingering, 'fingering', warnings, sanitizeFingeringValue,
    );
    if (fingering) fields.fingering = fingering;

    const fretRange = takeScalar(
        scan, ai.fretRange, 'fretRange', warnings, sanitizeFretRangeValue,
    );
    if (fretRange) fields.fretRange = fretRange;

    const progression = takeScalar(
        scan, ai.progression, 'progression', warnings, sanitizeProgressionValue,
    );
    if (progression) fields.progression = progression;

    const chordsPerMeasure = takeScalar(
        scan,
        ai.chordsPerMeasure,
        'chordsPerMeasure',
        warnings,
        sanitizeChordsPerMeasureValue,
    );
    if (chordsPerMeasure) fields.chordsPerMeasure = chordsPerMeasure;

    const rhythm = takeGroup(
        scan, ai.rhythm, 'rhythm', warnings, sanitizeRhythmValue,
    );
    if (rhythm) fields.rhythm = rhythm;

    const dynamics = takeGroup(
        scan, ai.dynamics, 'dynamics', warnings, sanitizeDynamicsValue,
    );
    if (dynamics) fields.dynamics = dynamics;

    const nonChordTones = takeGroup(
        scan,
        ai.nonChordTones,
        'nonChordTones',
        warnings,
        sanitizeNonChordTonesValue,
    );
    if (nonChordTones) fields.nonChordTones = nonChordTones;

    const phrase = takeGroup(
        scan, ai.phrase, 'phrase', warnings, sanitizePhraseValue,
    );
    if (phrase) fields.phrase = phrase;

    // 证据落在哪个残差，字段就归哪个作用域。piece-level 字段没有段内语义，
    // 带 segmentId 时直接丢弃并提示，避免被静默提升为全局。
    const globalFields: ImprovIntentFields = {};
    const segmentFields = new Map<string, ImprovIntentFields>();
    for (const key of Object.keys(fields) as ImprovIntentFieldsKey[]) {
        const record = fields[key];
        if (!record) continue;
        const segmentId = record.provenance.segmentId;
        if (!segmentId) {
            setIntentField(globalFields, key, record);
            continue;
        }
        if (!isSegmentableFieldKey(key)
            || !scan.segments.some(segment => segment.id === segmentId)) {
            addWarning(
                warnings,
                'aiSegmentFieldUnsupported',
                `${key}: segment-scoped ${key} is not supported`,
                segmentId,
            );
            continue;
        }
        const target = segmentFields.get(segmentId) ?? {};
        setIntentField(target, key, record);
        segmentFields.set(segmentId, target);
    }

    return { fields: globalFields, segmentFields };
}

// ============================================================
// 作用域解析
// ============================================================

interface MeasureRange {
    start: number;
    end: number;
}

function resolveScope(
    scope: ImprovSegmentScopeSpec,
    totalMeasures: number,
    previousEnd: number,
): MeasureRange {
    switch (scope.kind) {
        case 'firstN':
            // 不在 resolveScope 里夹取，让主流程统一判断越界并记录 segmentClamped。
            return { start: 0, end: scope.count };
        case 'lastN':
            return { start: totalMeasures - scope.count, end: totalMeasures };
        case 'measureRange':
            return { start: scope.start - 1, end: scope.end };
        case 'measure':
            return { start: scope.measure - 1, end: scope.measure };
        case 'fromMeasure':
            return { start: scope.start - 1, end: totalMeasures };
        case 'afterPrevious':
            return { start: previousEnd, end: totalMeasures };
    }
}

// ============================================================
// 主入口：resolveImprovPlan
// ============================================================

export function resolveImprovPlan({
    scan,
    base,
    ai,
}: ResolveImprovPlanInput): ImprovPlan {
    const warnings: ImprovPlanWarning[] = [];
    const sanitizedAi = sanitizeAi(scan, ai, warnings);
    const aiFields = sanitizedAi.fields;
    const baseFields = baseToFields(base);

    // 1. 全局字段按四级优先级合并（组内子键合并）。
    const fields = resolveFields([scan.fields, aiFields, baseFields]);

    // 2. 用最终 numMeasures 解析分段；缺省用本地默认，不写回 fields。
    const { min, max } = LOCAL_IMPROV_CONFIG.numMeasures;
    if (fields.numMeasures) {
        fields.numMeasures = {
            ...fields.numMeasures,
            value: Math.max(min, Math.min(max, fields.numMeasures.value)),
        };
    }
    const totalMeasures = fields.numMeasures?.value
        ?? LOCAL_IMPROV_CONFIG.defaults.numMeasures;

    const segments: ResolvedImprovSegment[] = [];
    const conflicts: ImprovConflict[] = [];
    let previousEnd = 0;

    for (const segment of scan.segments) {
        const raw = resolveScope(segment.scope, totalMeasures, previousEnd);
        if (raw.end <= raw.start || raw.end <= 0 || raw.start >= totalMeasures) {
            addWarning(
                warnings,
                'segmentOutOfRange',
                `${segment.id}: out of range (total ${totalMeasures} measures)`,
                segment.id,
            );
            continue;
        }

        const start = Math.max(0, raw.start);
        const end = Math.min(totalMeasures, raw.end);
        if (end <= start) {
            addWarning(
                warnings,
                'segmentOutOfRange',
                `${segment.id}: out of range (total ${totalMeasures} measures)`,
                segment.id,
            );
            continue;
        }
        if (start !== raw.start || end !== raw.end) {
            addWarning(
                warnings,
                'segmentClamped',
                `${segment.id}: clamped to measures ${start + 1}-${end}`,
                segment.id,
            );
        }

        for (const earlier of segments) {
            const overlapStart = Math.max(earlier.startMeasure, start);
            const overlapEnd = Math.min(earlier.endMeasure, end);
            if (overlapEnd > overlapStart) {
                conflicts.push({
                    winnerId: segment.id,
                    loserId: earlier.id,
                    startMeasure: overlapStart,
                    endMeasure: overlapEnd,
                });
            }
        }

        // 分段残差里的 AI 字段只并入该段；同段内 local 仍高于 ai。
        const aiSegmentFields = sanitizedAi.segmentFields.get(segment.id);
        const segmentFields = aiSegmentFields
            ? resolveFields([segment.fields, aiSegmentFields])
            : segment.fields;
        const effectiveFields = segment.reset
            ? { ...segmentFields }
            : mergeFields(fields, segmentFields);

        segments.push({
            id: segment.id,
            scope: segment.scope,
            startMeasure: start,
            endMeasure: end,
            reset: segment.reset,
            inheritsGlobal: !segment.reset,
            fields: segmentFields,
            effectiveFields,
        });
        previousEnd = end;
    }

    // 3. 每个小节最终归属：后写段覆盖先写段。
    const measureOwners: (string | null)[] = Array.from(
        { length: totalMeasures },
        () => null,
    );
    for (const segment of segments) {
        for (let measure = segment.startMeasure; measure < segment.endMeasure; measure++) {
            measureOwners[measure] = segment.id;
        }
    }

    return {
        fields,
        segments,
        conflicts,
        warnings,
        measureOwners,
        scan,
    };
}

// ============================================================
// 主入口：buildGenerationOptions
// ============================================================

function enumerateRecord(
    key: ImprovIntentFieldsKey,
    record: ImprovFieldRecord<unknown>,
    prefix: string,
    output: ImprovDroppedField[],
): void {
    if (isGroupKey(key)) {
        const subkeyProvenance = record.subkeyProvenance as
            | Partial<Record<string, { source: ImprovFieldSource }>>
            | undefined;
        for (const subkey of GROUP_SUBKEYS[key]) {
            const value = (record.value as Record<string, unknown>)[subkey];
            if (value === undefined) continue;
            output.push({
                path: `${prefix}${key}.${subkey}`,
                value,
                source: subkeyProvenance?.[subkey]?.source
                    ?? record.provenance.source,
            });
        }
        return;
    }
    output.push({
        path: `${prefix}${key}`,
        value: record.value,
        source: record.provenance.source,
    });
}

function enumerateFields(
    fields: ImprovIntentFields,
    prefix: string,
    output: ImprovDroppedField[],
): void {
    for (const key of Object.keys(fields) as ImprovIntentFieldsKey[]) {
        const record = fields[key];
        if (!record) continue;
        enumerateRecord(key, record, prefix, output);
    }
}

export function buildGenerationOptions({
    plan,
    scan,
    score,
    seed,
    practice,
    overrides,
}: BuildGenerationOptionsInput): ImprovGenerationOptions {
    const options: Partial<ImprovOptions> = { ...(score ?? {}) };
    const fields = plan.fields;
    const effectiveScan = scan ?? plan.scan;

    if (fields.numMeasures) options.numMeasures = fields.numMeasures.value;
    if (fields.key) options.key = fields.key.value;
    if (fields.scaleType) options.scaleType = fields.scaleType.value;
    if (fields.style) options.style = fields.style.value;
    if (fields.density) options.density = fields.density.value;
    if (fields.timeSignature) options.timeSignature = fields.timeSignature.value;
    if (fields.fingering) options.fingering = fields.fingering.value;
    if (fields.fretRange) options.fretRange = fields.fretRange.value;
    if (fields.progression) options.progression = fields.progression.value;
    if (practice !== undefined) options.practice = practice;

    const numMeasures = fields.numMeasures?.value
        ?? options.numMeasures
        ?? LOCAL_IMPROV_CONFIG.defaults.numMeasures;
    const timeSignature = fields.timeSignature?.value
        ?? options.timeSignature
        ?? LOCAL_IMPROV_CONFIG.defaults.timeSignature;

    // 描述里的小节写法优先于标签进行/下拉预设；它带小节边界，必须整段展开。
    const bars = parseDescriptionChordChart(globalDescriptionText(effectiveScan));
    let chartDrops: ImprovDroppedField[] = [];
    let chordsPerMeasureConsumed = false;
    if (bars) {
        options.chordChart = chordChartFromBars(bars, numMeasures, timeSignature);
        // 本地标签进行仍优先；其余来源（AI / UI）让位给描述写出的和弦。
        const progressionRecord = fields.progression;
        const progressionSource = progressionRecord?.provenance.source;
        if (progressionRecord) {
            const source = progressionRecord.provenance.source;
            if (source !== 'local' && source !== 'ui') {
                chartDrops.push({
                    path: 'progression',
                    value: progressionRecord.value,
                    source,
                });
            }
        }
        if (progressionSource !== 'local') {
            options.progression = bars.flat();
        }
    } else {
        // 每小节多和弦在 v1 里通过 chordChart 消费（与 UI 的展开口径一致）。
        const chordsPerMeasure = fields.chordsPerMeasure?.value;
        if (chordsPerMeasure !== undefined && chordsPerMeasure > 1) {
            const progression = fields.progression?.value
                ?? options.progression
                ?? [1];
            options.chordChart = buildChordChart(
                progression,
                numMeasures,
                chordsPerMeasure,
                timeSignature,
            );
            chordsPerMeasureConsumed = true;
        }
    }

    if (overrides) Object.assign(options, overrides);
    if (seed !== undefined) options.seed = seed;

    const extensions: ImprovIntentExtensions = {};
    for (const key of IMPROV_INTENT_GROUP_KEYS) {
        if (fields[key]) extensions[key] = fields[key];
    }

    const dropped: ImprovDroppedField[] = [...chartDrops];
    for (const key of IMPROV_INTENT_GROUP_KEYS) {
        const record = fields[key];
        if (!record) continue;
        enumerateRecord(key, record, '', dropped);
    }
    for (const segment of plan.segments) {
        enumerateFields(segment.fields, `segments[${segment.id}].`, dropped);
    }
    // 描述写明「每小节 N 个和弦」且真正展开成 chordChart 时已被消费；
    // 只有被小节写法覆盖、或因取值没有触发展开时才需要说明它未生效。
    if (fields.chordsPerMeasure
        && fields.chordsPerMeasure.provenance.source !== 'ui'
        && !chordsPerMeasureConsumed) {
        dropped.push({
            path: 'chordsPerMeasure',
            value: fields.chordsPerMeasure.value,
            source: fields.chordsPerMeasure.provenance.source,
        });
    }

    return {
        options,
        extensions,
        segments: plan.segments,
        dropped,
        descriptionChartExpanded: bars !== null,
    };
}
