/**
 * intentValidation — AI 意图字段的纯值校验。
 *
 * 解析器（features/ai）与合并器（resolveIntent）共用同一套白名单；
 * 两边各写一份会让「AI 返回合法但合并时被丢」或反过来的问题静默出现。
 *
 * 只校验值本身；证据是否落在残差由 `resolveIntent` 负责。
 */

import { LOCAL_IMPROV_CONFIG } from '../../config.ts';
import type {
    AccentPlacement,
    DynamicsIntent,
    FingeringPattern,
    FretRange,
    LocalDensity,
    LocalStyle,
    MelodicContour,
    NonChordToneIntent,
    PhraseEnding,
    PhraseIntent,
    PhraseLength,
    Progression,
    RhythmFeel,
    RhythmIntent,
    RhythmSubdivision,
    ScaleType,
    SyncLevel,
} from '../../types/improv/index.ts';
import {
    ACCENT_PLACEMENTS,
    DYNAMIC_CONTRASTS,
    DYNAMIC_LEVELS,
    FINGERING_PATTERNS,
    LOCAL_DENSITIES,
    LOCAL_STYLES,
    MELODIC_CONTOURS,
    NON_CHORD_POLICIES,
    PHRASE_ENDINGS,
    PHRASE_LENGTHS,
    RHYTHM_FEELS,
    RHYTHM_SUBDIVISIONS,
    SCALE_TYPES,
    SYNC_LEVELS,
} from '../../types/improv/index.ts';
import { parseKey } from './pitch.ts';
import { isProgressionStep, parseProgressionText } from './progression.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOneOf<T extends string>(
    values: readonly T[],
    value: unknown,
): value is T {
    return typeof value === 'string' && (values as readonly string[]).includes(value);
}

export function sanitizeNumMeasures(value: unknown): number | undefined {
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
        return undefined;
    }
    const { min, max } = LOCAL_IMPROV_CONFIG.numMeasures;
    return Math.max(min, Math.min(max, value));
}

export function sanitizeKey(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    return parseKey(value)?.key;
}

export function sanitizeScaleType(value: unknown): ScaleType | undefined {
    return isOneOf(SCALE_TYPES, value) ? value : undefined;
}

export function sanitizeStyle(value: unknown): LocalStyle | undefined {
    return isOneOf(LOCAL_STYLES, value) ? value : undefined;
}

export function sanitizeDensity(value: unknown): LocalDensity | undefined {
    return isOneOf(LOCAL_DENSITIES, value) ? value : undefined;
}

export function sanitizeTimeSignature(value: unknown): string | undefined {
    return typeof value === 'string'
        && LOCAL_IMPROV_CONFIG.timeSignatures.includes(value)
        ? value
        : undefined;
}

export function sanitizeFingering(value: unknown): FingeringPattern | undefined {
    return isOneOf(FINGERING_PATTERNS, value) ? value : undefined;
}

export function sanitizeFretRange(value: unknown): FretRange | undefined {
    if (!isRecord(value)) return undefined;
    const { min, max } = value;
    if (typeof min !== 'number' || typeof max !== 'number') return undefined;
    if (!Number.isFinite(min) || !Number.isFinite(max)) return undefined;
    const { fretMin, fretMax } = LOCAL_IMPROV_CONFIG.playability;
    const clamp = (fret: number): number =>
        Math.max(fretMin, Math.min(fretMax, Math.round(fret)));
    const low = clamp(min);
    const high = clamp(max);
    return low <= high ? { min: low, max: high } : { min: high, max: low };
}

export function sanitizeProgression(value: unknown): Progression | undefined {
    if (typeof value === 'string') {
        return parseProgressionText(value) ?? undefined;
    }
    if (!Array.isArray(value) || value.length === 0) return undefined;
    return value.every(isProgressionStep) ? [...value] : undefined;
}

export function sanitizeChordsPerMeasure(value: unknown): number | undefined {
    if (typeof value !== 'number' || !Number.isInteger(value)) return undefined;
    const { min, max } = LOCAL_IMPROV_CONFIG.chordsPerMeasure;
    if (value < min) return undefined;
    // 与本地扫描一致：超过上限按上限处理，避免同一描述两条路径结果不同。
    return Math.min(max, value);
}

function isPhraseLength(value: unknown): value is PhraseLength {
    return typeof value === 'number'
        && (PHRASE_LENGTHS as readonly number[]).includes(value);
}

export function sanitizeRhythm(value: unknown): RhythmIntent | undefined {
    if (!isRecord(value)) return undefined;
    const intent: RhythmIntent = {};
    if (isOneOf<RhythmFeel>(RHYTHM_FEELS, value.feel)) intent.feel = value.feel;
    if (isOneOf<RhythmSubdivision>(RHYTHM_SUBDIVISIONS, value.subdivision)) {
        intent.subdivision = value.subdivision;
    }
    if (isOneOf<SyncLevel>(SYNC_LEVELS, value.syncopation)) {
        intent.syncopation = value.syncopation;
    }
    return Object.keys(intent).length > 0 ? intent : undefined;
}

export function sanitizeDynamics(value: unknown): DynamicsIntent | undefined {
    if (!isRecord(value)) return undefined;
    const intent: DynamicsIntent = {};
    if (isOneOf(DYNAMIC_LEVELS, value.level)) intent.level = value.level;
    if (isOneOf(DYNAMIC_CONTRASTS, value.contrast)) intent.contrast = value.contrast;
    if (Array.isArray(value.accents)) {
        const accents = value.accents.filter(
            (entry): entry is AccentPlacement => isOneOf(ACCENT_PLACEMENTS, entry),
        );
        if (accents.length > 0) intent.accents = accents;
    }
    return Object.keys(intent).length > 0 ? intent : undefined;
}

export function sanitizeNonChordTones(value: unknown): NonChordToneIntent | undefined {
    if (!isRecord(value) || !isOneOf(NON_CHORD_POLICIES, value.policy)) {
        return undefined;
    }
    return { policy: value.policy };
}

export function sanitizePhrase(value: unknown): PhraseIntent | undefined {
    if (!isRecord(value)) return undefined;
    const intent: PhraseIntent = {};
    if (isPhraseLength(value.lengthMeasures)) {
        intent.lengthMeasures = value.lengthMeasures;
    }
    if (isOneOf<MelodicContour>(MELODIC_CONTOURS, value.contour)) {
        intent.contour = value.contour;
    }
    if (typeof value.questionAnswer === 'boolean') {
        intent.questionAnswer = value.questionAnswer;
    }
    if (isOneOf<PhraseEnding>(PHRASE_ENDINGS, value.ending)) {
        intent.ending = value.ending;
    }
    return Object.keys(intent).length > 0 ? intent : undefined;
}
