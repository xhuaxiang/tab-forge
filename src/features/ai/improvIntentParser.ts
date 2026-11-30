/**
 * improvIntentParser — 解析「AI 意图解析」阶段返回的 JSON。
 *
 * AI 输出一律按不可信处理：逐字段、逐子键白名单校验；非法字段单独丢弃，
 * 不因为一个字段坏了就整包失败。只有 JSON 本身非法才返回 error。
 *
 * 证据这里只检查「是不是字符串」；证据是否来自残差由 `resolveIntent`
 * 统一判断（那里才有 scan 上下文）。
 */

import type {
    ImprovAiField,
    ImprovAiIntentFields,
    PracticeFocus,
} from '../../core/types/improv/index.ts';
import { PRACTICE_FOCUSES } from '../../core/types/improv/index.ts';
import { t } from '../../core/i18n/index.ts';
import {
    sanitizeChordsPerMeasure,
    sanitizeDensity,
    sanitizeDynamics,
    sanitizeFingering,
    sanitizeFretRange,
    sanitizeKey,
    sanitizeNonChordTones,
    sanitizeNumMeasures,
    sanitizePhrase,
    sanitizeProgression,
    sanitizeRhythm,
    sanitizeScaleType,
    sanitizeStyle,
    sanitizeTimeSignature,
} from '../../core/utils/improv/intentValidation.ts';
import { extractJsonObject } from './jsonExtract.ts';

export interface ImprovIntentParseResult {
    fields: ImprovAiIntentFields;
    /**
     * AI 判断的练习意图；无法判断时为 null（不要默认 none）。
     * 与字段一样带证据，pipeline 会再次校验证据是否来自残差。
     */
    practice: ImprovAiField<PracticeFocus> | null;
    unsupported: string[];
    rationale: string;
    error?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pickField<T>(
    raw: unknown,
    sanitize: (value: unknown) => T | undefined,
): ImprovAiField<T> | undefined {
    if (!isRecord(raw)) return undefined;
    const value = sanitize(raw.value);
    if (value === undefined) return undefined;
    const evidence = typeof raw.evidence === 'string' ? raw.evidence : undefined;
    return evidence === undefined ? { value } : { value, evidence };
}

function sanitizePractice(value: unknown): PracticeFocus | undefined {
    return typeof value === 'string'
        && (PRACTICE_FOCUSES as readonly string[]).includes(value)
        ? value as PracticeFocus
        : undefined;
}

function sanitizeUnsupported(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    return value
        .filter((item): item is string => typeof item === 'string')
        .map(item => item.trim())
        .filter(item => item.length > 0)
        .map(item => item.slice(0, 200))
        .slice(0, 5);
}

/**
 * 解析意图响应。
 *
 * @returns JSON 非法时 `error` 非空、`fields` 为空对象；其余情况尽量保留合法字段。
 */
export function parseImprovIntentResponse(text: string): ImprovIntentParseResult {
    const parsed = extractJsonObject(text);
    if (!isRecord(parsed)) {
        return {
            fields: {},
            practice: null,
            unsupported: [],
            rationale: '',
            error: t('ai.error.invalidJson'),
        };
    }

    const fields: ImprovAiIntentFields = {};

    const numMeasures = pickField(parsed.numMeasures, sanitizeNumMeasures);
    if (numMeasures) fields.numMeasures = numMeasures;
    const key = pickField(parsed.key, sanitizeKey);
    if (key) fields.key = key;
    const scaleType = pickField(parsed.scaleType, sanitizeScaleType);
    if (scaleType) fields.scaleType = scaleType;
    const style = pickField(parsed.style, sanitizeStyle);
    if (style) fields.style = style;
    const density = pickField(parsed.density, sanitizeDensity);
    if (density) fields.density = density;
    const timeSignature = pickField(parsed.timeSignature, sanitizeTimeSignature);
    if (timeSignature) fields.timeSignature = timeSignature;
    const fingering = pickField(parsed.fingering, sanitizeFingering);
    if (fingering) fields.fingering = fingering;
    const fretRange = pickField(parsed.fretRange, sanitizeFretRange);
    if (fretRange) fields.fretRange = fretRange;
    const progression = pickField(parsed.progression, sanitizeProgression);
    if (progression) fields.progression = progression;
    const chordsPerMeasure = pickField(parsed.chordsPerMeasure, sanitizeChordsPerMeasure);
    if (chordsPerMeasure) fields.chordsPerMeasure = chordsPerMeasure;

    const rhythm = pickField(parsed.rhythm, sanitizeRhythm);
    if (rhythm) fields.rhythm = rhythm;
    const dynamics = pickField(parsed.dynamics, sanitizeDynamics);
    if (dynamics) fields.dynamics = dynamics;
    const nonChordTones = pickField(parsed.nonChordTones, sanitizeNonChordTones);
    if (nonChordTones) fields.nonChordTones = nonChordTones;
    const phrase = pickField(parsed.phrase, sanitizePhrase);
    if (phrase) fields.phrase = phrase;

    const rationale = typeof parsed.rationale === 'string'
        ? parsed.rationale.trim().slice(0, 300)
        : '';

    return {
        fields,
        practice: pickField(parsed.practice, sanitizePractice) ?? null,
        unsupported: sanitizeUnsupported(parsed.unsupported),
        rationale,
    };
}
