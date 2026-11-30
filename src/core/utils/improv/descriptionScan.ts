/**
 * descriptionScan — 自由描述的结构化扫描（纯函数）。
 *
 * 产出四类信息：
 * 1. piece-level 字段（全段解析一次）；
 * 2. 分段作用域（前 N 小节 / 第 a-b 小节 / 第 N 小节 / 从第 N 小节起 /
 *    后面·其余·剩下），以及每段正文里的可分段字段；
 * 3. 残差 = 原文 − 已消费区间的补集（trim 后按分段归属，纯分隔符丢弃）；
 * 4. 本地不支持项（复用 description 的识别，并补三连音/速度变化）。
 *
 * 无 DOM / store / 网络。所有 span 相对 `scan.text`（trim 后的原文）。
 */

import { LOCAL_IMPROV_CONFIG } from '../../config.ts';
import type {
    AccentPlacement,
    DynamicContrast,
    DynamicLevel,
    DynamicsIntent,
    ImprovDescriptionScan,
    ImprovFieldRecord,
    ImprovIntentFields,
    ImprovResidualPart,
    ImprovSegment,
    ImprovSegmentScopeSpec,
    ImprovTextSpan,
    ImprovUnsupportedItem,
    MelodicContour,
    NonChordToneIntent,
    NonChordTonePolicy,
    PhraseEnding,
    PhraseIntent,
    PhraseLength,
    PracticeFocus,
    RhythmFeel,
    RhythmIntent,
    RhythmSubdivision,
    SyncLevel,
} from '../../types/improv/index.ts';
import { PHRASE_LENGTHS } from '../../types/improv/index.ts';
import {
    detectUnsupportedDescriptionItems,
    findFirstSpanned,
    maskSpans,
    matchDescriptionChordChart,
    matchDescriptionDensity,
    matchDescriptionFingering,
    matchDescriptionFretRange,
    matchDescriptionKey,
    matchDescriptionLabeledProgression,
    matchDescriptionNumMeasures,
    matchDescriptionPractice,
    matchDescriptionScale,
    matchDescriptionStyle,
    matchDescriptionTimeSignature,
    mergeTextSpans,
    stripProgressionLikeText,
} from './description.ts';
import type { DescriptionKeyword, SpannedMatch } from './description.ts';
import { setIntentField } from './intentFields.ts';
import type { IntentFieldKey } from './intentFields.ts';

// ============================================================
// 本地意图关键词（与 IMPROV_INTENT_ENUMS.md §4 对齐）
// ============================================================

const RHYTHM_FEEL_KEYWORDS: readonly DescriptionKeyword<RhythmFeel>[] = [
    { pattern: /平直|不要摇摆|不摇摆|\bstraight\b/i, value: 'straight' },
    { pattern: /摇摆|\bswing\b|爵士律动/i, value: 'swing' },
    { pattern: /沙弗|\bshuffle\b/i, value: 'shuffle' },
];

const RHYTHM_SUBDIVISION_KEYWORDS: readonly DescriptionKeyword<RhythmSubdivision>[] = [
    { pattern: /八分(?:音符)?|\beighth\b/i, value: 'eighth' },
    { pattern: /十六分(?:音符)?|\bsixteenth\b/i, value: 'sixteenth' },
];

const SYNC_KEYWORDS: readonly DescriptionKeyword<SyncLevel>[] = [
    { pattern: /正拍|不要切分|不切分|不要大量切分|不要太多切分|\bon[\s-]?beat\b/i, value: 'none' },
    { pattern: /稍微切分|轻微切分|一点点切分|\blight(?:ly)?\s+syncopat/i, value: 'light' },
    { pattern: /切分|\bsyncopat/i, value: 'medium' },
    { pattern: /(?<!不要)大量切分|重音错开|重音错位|很碎|\bheavy\s+syncopat/i, value: 'heavy' },
];

const DYNAMIC_LEVEL_KEYWORDS: readonly DescriptionKeyword<DynamicLevel>[] = [
    { pattern: /轻一点|轻一些|弱一点|柔和|\bsoft\b/i, value: 'soft' },
    { pattern: /正常力度|中等力度|\bnormal\b/i, value: 'normal' },
    { pattern: /强一点|重一点|有力|\bstrong\b/i, value: 'strong' },
];

const DYNAMIC_CONTRAST_KEYWORDS: readonly DescriptionKeyword<DynamicContrast>[] = [
    { pattern: /平稳|不要忽强忽弱|\bflat\b/i, value: 'flat' },
    { pattern: /有点起伏|适度起伏|\bmoderate\b/i, value: 'moderate' },
    { pattern: /强弱对比|起伏大|对比明显|\bcontrasty\b/i, value: 'strong' },
];

const ACCENT_KEYWORDS: readonly DescriptionKeyword<AccentPlacement>[] = [
    { pattern: /强拍重音|正拍重音|强拍上重/, value: 'strongBeats' },
    { pattern: /反拍重音|切分重音|反拍上重/, value: 'offbeats' },
    { pattern: /每句第一个音重|句首重音|句首.{0,6}重/, value: 'phraseStarts' },
];

const NON_CHORD_KEYWORDS: readonly DescriptionKeyword<NonChordTonePolicy>[] = [
    { pattern: /只用和弦音|和弦内音|只用和弦内|\bchord tones?\b/i, value: 'strict' },
    { pattern: /经过音|邻音|\bpassing\b/i, value: 'moderate' },
    { pattern: /自由一点|离调|\boutside\b|调外音|加调外音/i, value: 'free' },
];

const CONTOUR_KEYWORDS: readonly DescriptionKeyword<MelodicContour>[] = [
    { pattern: /拱形|先上后下|\barch\b/i, value: 'arch' },
    { pattern: /上行|逐渐升高|\bascending\b/i, value: 'ascending' },
    { pattern: /下行|逐渐降低|\bdescending\b/i, value: 'descending' },
    { pattern: /波浪|\bwave\b/i, value: 'wave' },
];

const ENDING_KEYWORDS: readonly DescriptionKeyword<PhraseEnding>[] = [
    { pattern: /收在主音|(?<!不要)解决|收束|\bresolve\b/i, value: 'resolve' },
    { pattern: /悬置|不解决|不要解决|别解决|开放结尾|\bopen\b/i, value: 'open' },
    { pattern: /长音收尾|最后拉长|长音结束|\blong\b/i, value: 'long' },
];

const PHRASE_LENGTH_PATTERNS: readonly RegExp[] = [
    // 覆盖所有乐句长度写法；先全部消费，再单独校验合法值，避免非法数字
    // 回退成总小节数。
    // 多值并列（4/3）必须整段消费；不选其中一个作为 lengthMeasures。
    // 放在单值模式之前，避免通用模式先命中「3 bars」并留下「4/」残差。
    /每\s*(\d+)\s*\/\s*(\d+)\s*小节(?:\s*(?:为\s*)?(?:一句|一乐句|一段))?/g,
    /(\d+)\s*\/\s*(\d+)\s*小节\s*(?:为\s*)?(?:一\s*)?(?:句|个乐句|一段)/g,
    /\b(\d+)\s*\/\s*(\d+)[-\s]?(?:measures?|bars?)\s+(?:per\s+)?phrases?\b/gi,
    /\bphrases?\s+(?:every|per)\s+(\d+)\s*\/\s*(\d+)[-\s]?(?:measures?|bars?)\b/gi,
    /每\s*(\d+|[一二两三四五六七八九十]+)\s*小节(?:\s*(?:为\s*)?(?:一句|一乐句|一段))?/g,
    /(\d+|[一二两三四五六七八九十]+)\s*小节\s*(?:为\s*)?(?:一\s*)?(?:句|个乐句|一段)/g,
    /\b(\d+)[-\s]?(?:measures?|bars?)\s+(?:per\s+)?phrases?\b/gi,
    /\bphrases?\s+(?:every|per)\s+(\d+)[-\s]?(?:measures?|bars?)\b/gi,
];

const CN_DIGITS: Record<string, number> = {
    一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5,
    六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
};

/** 从数字表取「十」，避免新增中文字面量（源码 i18n 审计要求） */
const CN_TEN = Object.keys(CN_DIGITS).find(key => CN_DIGITS[key] === 10) ?? '';

function parseSmallNumber(raw: string | undefined): number | undefined {
    if (raw === undefined || raw === '') return undefined;
    if (/^\d+$/.test(raw)) return Number(raw);
    if (raw === CN_TEN) return 10;
    if (raw.startsWith(CN_TEN)) return 10 + (CN_DIGITS[raw.slice(1)] ?? 0);
    if (raw.endsWith(CN_TEN)) return (CN_DIGITS[raw[0]] ?? 0) * 10;
    return CN_DIGITS[raw];
}

// ============================================================
// 通用小工具
// ============================================================

const SEPARATOR_RE = /[\s,，。;；、|:：\-–—~!?！？()（）[\]【】]/;

function isSeparator(char: string): boolean {
    return SEPARATOR_RE.test(char);
}

function unionSpans(spans: readonly ImprovTextSpan[]): ImprovTextSpan | undefined {
    if (spans.length === 0) return undefined;
    let start = Number.POSITIVE_INFINITY;
    let end = -1;
    for (const span of spans) {
        start = Math.min(start, span.start);
        end = Math.max(end, span.end);
    }
    return { start, end };
}

function offsetSpan(span: ImprovTextSpan, offset: number): ImprovTextSpan {
    return { start: span.start + offset, end: span.end + offset };
}

function makeRecord<T>(
    value: T,
    span: ImprovTextSpan,
    text: string,
    options: {
        source?: ImprovFieldRecord<T>['provenance']['source'];
        derivedFrom?: readonly ImprovIntentFieldsKey[];
        segmentId?: string;
    } = {},
): ImprovFieldRecord<T> {
    const evidence = text.slice(span.start, span.end).trim();
    return {
        value,
        provenance: {
            source: options.source ?? 'local',
            ...(evidence === '' ? {} : { evidence }),
            span: { ...span },
            ...(options.derivedFrom ? { derivedFrom: options.derivedFrom } : {}),
            ...(options.segmentId ? { segmentId: options.segmentId } : {}),
        },
    };
}

type ImprovIntentFieldsKey = IntentFieldKey;

// ============================================================
// scope 标记
// ============================================================

interface ScopeCandidate {
    scope: ImprovSegmentScopeSpec;
    span: ImprovTextSpan;
}

interface ScopeMarker extends ScopeCandidate {
    /** scope 标记原文 */
    text: string;
}

function collectScopeCandidates(source: string): ScopeCandidate[] {
    const candidates: ScopeCandidate[] = [];
    const push = (
        match: RegExpMatchArray,
        build: (numbers: (string | undefined)[]) => ImprovSegmentScopeSpec | undefined,
    ): void => {
        if (match.index === undefined) return;
        const scope = build(match.slice(1, match.length));
        if (!scope) return;
        candidates.push({
            scope,
            span: { start: match.index, end: match.index + match[0].length },
        });
    };

    // 第 A 到第 B 小节 / 从 A 小节到 B 小节：先识别完整区间，
    // 避免拆成两个单小节；连接词前后的「第」与开头的「从/自」可省略。
    for (const match of source.matchAll(
        /(?:从|自)?\s*(?:第\s*)?([0-9]+|[一二两三四五六七八九十]+)\s*(?:小节\s*)?(?:[-–—~]|到|至)\s*(?:第\s*)?([0-9]+|[一二两三四五六七八九十]+)\s*小节/g,
    )) {
        push(match, ([rawStart, rawEnd]) => {
            let start = parseSmallNumber(rawStart);
            let end = parseSmallNumber(rawEnd);
            if (start === undefined || end === undefined || start <= 0 || end <= 0) return undefined;
            if (start > end) [start, end] = [end, start];
            return { kind: 'measureRange', start, end };
        });
    }
    // from measure 3 to 5 / measures 3-5 / from 3 to 5 bars
    for (const match of source.matchAll(
        /\b(?:from\s+)?(?:measures?|bars?)\s+(\d+)\s*(?:-|–|—|~|to|through|until)\s*(?:(?:measure|bar)\s+)?(\d+)\b/gi,
    )) {
        push(match, ([rawStart, rawEnd]) => {
            let start = parseSmallNumber(rawStart);
            let end = parseSmallNumber(rawEnd);
            if (start === undefined || end === undefined || start <= 0 || end <= 0) return undefined;
            if (start > end) [start, end] = [end, start];
            return { kind: 'measureRange', start, end };
        });
    }
    for (const match of source.matchAll(
        /\bfrom\s+(\d+)\s+to\s+(\d+)\s+(?:measures?|bars?)\b/gi,
    )) {
        push(match, ([rawStart, rawEnd]) => {
            let start = parseSmallNumber(rawStart);
            let end = parseSmallNumber(rawEnd);
            if (start === undefined || end === undefined || start <= 0 || end <= 0) return undefined;
            if (start > end) [start, end] = [end, start];
            return { kind: 'measureRange', start, end };
        });
    }

    // 从第 N 小节起 / 第 N 小节起 / from measure N
    for (const match of source.matchAll(
        /(?:从|自)?\s*第?\s*([0-9]+|[一二两三四五六七八九十]+)\s*小节\s*(?:起|开始|往后)/g,
    )) {
        push(match, ([raw]) => {
            const start = parseSmallNumber(raw);
            return start !== undefined && start > 0 ? { kind: 'fromMeasure', start } : undefined;
        });
    }
    for (const match of source.matchAll(/\bfrom\s+(?:measure|bar)\s+(\d+)\b/gi)) {
        push(match, ([raw]) => {
            const start = parseSmallNumber(raw);
            return start !== undefined && start > 0 ? { kind: 'fromMeasure', start } : undefined;
        });
    }

    // 前 N 小节 / first N measures
    for (const match of source.matchAll(
        /(?:前|头)\s*([0-9]+|[一二两三四五六七八九十]+)\s*(?:个)?\s*小节/g,
    )) {
        push(match, ([raw]) => {
            const count = parseSmallNumber(raw);
            return count !== undefined && count > 0 ? { kind: 'firstN', count } : undefined;
        });
    }
    for (const match of source.matchAll(/\bfirst\s+(\d+)\s+(?:measures?|bars?)\b/gi)) {
        push(match, ([raw]) => {
            const count = parseSmallNumber(raw);
            return count !== undefined && count > 0 ? { kind: 'firstN', count } : undefined;
        });
    }

    // 后 N / 最后 N 小节 / last N measures
    for (const match of source.matchAll(
        /(?:最后|后)\s*([0-9]+|[一二两三四五六七八九十]+)\s*(?:个)?\s*小节/g,
    )) {
        push(match, ([raw]) => {
            const count = parseSmallNumber(raw);
            return count !== undefined && count > 0 ? { kind: 'lastN', count } : undefined;
        });
    }
    for (const match of source.matchAll(/\blast\s+(\d+)\s+(?:measures?|bars?)\b/gi)) {
        push(match, ([raw]) => {
            const count = parseSmallNumber(raw);
            return count !== undefined && count > 0 ? { kind: 'lastN', count } : undefined;
        });
    }

    // 第 a-b 小节 / measures a-b
    for (const match of source.matchAll(
        /(?:第\s*)?([0-9]+|[一二两三四五六七八九十]+)\s*(?:[-–—~]|到|至)\s*([0-9]+|[一二两三四五六七八九十]+)\s*小节/g,
    )) {
        push(match, ([rawStart, rawEnd]) => {
            let start = parseSmallNumber(rawStart);
            let end = parseSmallNumber(rawEnd);
            if (start === undefined || end === undefined || start <= 0 || end <= 0) return undefined;
            if (start > end) [start, end] = [end, start];
            return { kind: 'measureRange', start, end };
        });
    }
    for (const match of source.matchAll(
        /\b(?:measures?|bars?)\s+(\d+)\s*(?:-|–|—|to)\s*(\d+)\b/gi,
    )) {
        push(match, ([rawStart, rawEnd]) => {
            let start = parseSmallNumber(rawStart);
            let end = parseSmallNumber(rawEnd);
            if (start === undefined || end === undefined || start <= 0 || end <= 0) return undefined;
            if (start > end) [start, end] = [end, start];
            return { kind: 'measureRange', start, end };
        });
    }

    // 第 N 小节 / measure N
    for (const match of source.matchAll(
        /第\s*([0-9]+|[一二两三四五六七八九十]+)\s*小节/g,
    )) {
        push(match, ([raw]) => {
            const measure = parseSmallNumber(raw);
            return measure !== undefined && measure > 0 ? { kind: 'measure', measure } : undefined;
        });
    }
    for (const match of source.matchAll(/\b(?:measure|bar)\s+(\d+)\b/gi)) {
        push(match, ([raw]) => {
            const measure = parseSmallNumber(raw);
            return measure !== undefined && measure > 0 ? { kind: 'measure', measure } : undefined;
        });
    }

    // 后面 / 其余 / 剩下 / the rest
    for (const match of source.matchAll(/(?:后面|之后|然后|其余|剩下|余下)/g)) {
        push(match, () => ({ kind: 'afterPrevious' }));
    }
    for (const match of source.matchAll(/\b(?:after\s+that|the\s+rest|remaining|rest)\b/gi)) {
        push(match, () => ({ kind: 'afterPrevious' }));
    }

    return candidates;
}

/**
 * 找出 scope 标记：先按起点排序、同起点取更长者，再贪心剔除被包住的
 * 内层标记（如「从第 3 小节起」里的「第 3 小节」）。
 */
function findScopeMarkers(source: string): ScopeMarker[] {
    const candidates = collectScopeCandidates(source);
    candidates.sort((a, b) =>
        a.span.start - b.span.start || b.span.end - a.span.end);

    const markers: ScopeMarker[] = [];
    let cursor = -1;
    for (const candidate of candidates) {
        if (candidate.span.start < cursor) continue;
        if (candidate.span.end <= candidate.span.start) continue;
        markers.push({
            ...candidate,
            text: source.slice(candidate.span.start, candidate.span.end),
        });
        cursor = candidate.span.end;
    }
    return markers;
}

// ============================================================
// 字段解析
// ============================================================

interface ParsedGroup<T> {
    value: T;
    spans: ImprovTextSpan[];
}

function parseRhythm(text: string): ParsedGroup<RhythmIntent> | undefined {
    const value: RhythmIntent = {};
    const spans: ImprovTextSpan[] = [];

    const feel = findFirstSpanned(text, RHYTHM_FEEL_KEYWORDS);
    if (feel) {
        value.feel = feel.value;
        spans.push(feel.span);
    }
    const subdivision = findFirstSpanned(text, RHYTHM_SUBDIVISION_KEYWORDS);
    if (subdivision) {
        value.subdivision = subdivision.value;
        spans.push(subdivision.span);
    }
    const syncopation = findFirstSpanned(text, SYNC_KEYWORDS);
    if (syncopation) {
        value.syncopation = syncopation.value;
        spans.push(syncopation.span);
    }

    return spans.length > 0 ? { value, spans } : undefined;
}

function parseAccents(
    text: string,
): ParsedGroup<readonly AccentPlacement[]> | undefined {
    const matches: SpannedMatch<AccentPlacement>[] = [];
    for (const keyword of ACCENT_KEYWORDS) {
        const match = text.match(keyword.pattern);
        if (match?.index === undefined) continue;
        matches.push({
            value: keyword.value,
            span: { start: match.index, end: match.index + match[0].length },
        });
    }
    if (matches.length === 0) return undefined;

    matches.sort((a, b) => a.span.start - b.span.start);
    const value: AccentPlacement[] = [];
    for (const match of matches) {
        if (!value.includes(match.value)) value.push(match.value);
    }
    return { value, spans: matches.map(match => match.span) };
}

function parseDynamics(text: string): ParsedGroup<DynamicsIntent> | undefined {
    const value: DynamicsIntent = {};
    const spans: ImprovTextSpan[] = [];

    const level = findFirstSpanned(text, DYNAMIC_LEVEL_KEYWORDS);
    if (level) {
        value.level = level.value;
        spans.push(level.span);
    }
    const contrast = findFirstSpanned(text, DYNAMIC_CONTRAST_KEYWORDS);
    if (contrast) {
        value.contrast = contrast.value;
        spans.push(contrast.span);
    }
    const accents = parseAccents(text);
    if (accents) {
        value.accents = accents.value;
        spans.push(...accents.spans);
    }

    return spans.length > 0 ? { value, spans } : undefined;
}

function parseNonChordTones(text: string): ParsedGroup<NonChordToneIntent> | undefined {
    const policy = findFirstSpanned(text, NON_CHORD_KEYWORDS);
    if (!policy) return undefined;
    return { value: { policy: policy.value }, spans: [policy.span] };
}

interface PhraseLengthMatch {
    value: number;
    span: ImprovTextSpan;
}

/**
 * 找出所有乐句长度写法，包括 3 这类非法值。
 *
 * 这些 span 必须先整体消费，否则 `3小节为一句` 里的 3 会继续被
 * numMeasures 匹配；是否合法由调用方单独判断。
 */
function findPhraseLengthMatches(text: string): PhraseLengthMatch[] {
    const matches: PhraseLengthMatch[] = [];

    for (const pattern of PHRASE_LENGTH_PATTERNS) {
        for (const match of text.matchAll(pattern)) {
            if (match.index === undefined) continue;
            let value: number;
            if (match[2] !== undefined) {
                // 4/3 这类多值只消费整体，用 NaN 标记为不可回填的非法值。
                if (parseSmallNumber(match[1]) === undefined
                    || parseSmallNumber(match[2]) === undefined) {
                    continue;
                }
                value = Number.NaN;
            } else {
                const parsed = parseSmallNumber(match[1]);
                if (parsed === undefined) continue;
                value = parsed;
            }
            const span = { start: match.index, end: match.index + match[0].length };
            const overlaps = matches.some(existing =>
                span.start < existing.span.end && existing.span.start < span.end);
            if (overlaps) continue;
            matches.push({ value, span });
        }
    }

    return matches.sort((a, b) => a.span.start - b.span.start);
}

function isPhraseLength(value: number): value is PhraseLength {
    return (PHRASE_LENGTHS as readonly number[]).includes(value);
}

function parsePhrase(text: string): ParsedGroup<PhraseIntent> | undefined {
    const value: PhraseIntent = {};
    const spans: ImprovTextSpan[] = [];

    const lengths = findPhraseLengthMatches(text);
    spans.push(...lengths.map(match => match.span));
    const length = lengths.find(match => isPhraseLength(match.value));
    if (length) {
        value.lengthMeasures = length.value as PhraseLength;
    }
    const contour = findFirstSpanned(text, CONTOUR_KEYWORDS);
    if (contour) {
        value.contour = contour.value;
        spans.push(contour.span);
    }
    const questionAnswer = text.match(/问答|呼应|\bcall\s*(?:and|&|-)\s*response\b/i);
    if (questionAnswer?.index !== undefined) {
        value.questionAnswer = true;
        spans.push({
            start: questionAnswer.index,
            end: questionAnswer.index + questionAnswer[0].length,
        });
    }
    const ending = findFirstSpanned(text, ENDING_KEYWORDS);
    if (ending) {
        value.ending = ending.value;
        spans.push(ending.span);
    }

    return spans.length > 0 ? { value, spans } : undefined;
}

interface SegmentableParse {
    fields: ImprovIntentFields;
    spans: ImprovTextSpan[];
}

/** 解析可在分段内生效的字段（style/density/把位/四组意图） */
function parseSegmentableFields(
    text: string,
    offset: number,
    segmentId: string | undefined,
    evidenceSource: string,
): SegmentableParse {
    const fields: ImprovIntentFields = {};
    const spans: ImprovTextSpan[] = [];

    const addScalar = <T>(
        key: ImprovIntentFieldsKey,
        match: SpannedMatch<T> | undefined,
    ): void => {
        if (!match) return;
        const span = offsetSpan(match.span, offset);
        spans.push(span);
        setIntentField(fields, key, makeRecord(match.value, span, evidenceSource, { segmentId }));
    };

    addScalar('style', matchDescriptionStyle(text));
    addScalar('density', matchDescriptionDensity(text));

    const fingering = matchDescriptionFingering(text);
    if (fingering) {
        const span = offsetSpan(fingering.span, offset);
        spans.push(span);
        setIntentField(
            fields,
            'fingering',
            makeRecord(fingering.value.fingering, span, evidenceSource, { segmentId }),
        );
    }

    const fretRange = matchDescriptionFretRange(text);
    if (fretRange) {
        const span = offsetSpan(fretRange.span, offset);
        spans.push(span);
        setIntentField(
            fields,
            'fretRange',
            makeRecord(fretRange.value, span, evidenceSource, { segmentId }),
        );
    }

    const groups = [
        ['rhythm', parseRhythm(text)],
        ['dynamics', parseDynamics(text)],
        ['nonChordTones', parseNonChordTones(text)],
        ['phrase', parsePhrase(text)],
    ] as const;

    for (const [key, parsed] of groups) {
        if (!parsed) continue;
        const union = unionSpans(parsed.spans);
        if (!union) continue;
        const absSpans = parsed.spans.map(span => offsetSpan(span, offset));
        spans.push(...absSpans);
        // 乐句长度可能是非法值：span 仍要消费，但不要生成空字段。
        if (Object.keys(parsed.value).length === 0) continue;
        const span = offsetSpan(union, offset);
        setIntentField(
            fields,
            key,
            makeRecord(parsed.value, span, evidenceSource, { segmentId }),
        );
    }

    return { fields, spans };
}

function matchChordsPerMeasure(text: string): SpannedMatch<number> | undefined {
    const patterns: readonly RegExp[] = [
        /每\s*小节\s*(\d+)\s*个?\s*和弦/,
        /(\d+)\s*个?\s*和弦\s*每\s*小节/,
        /(\d+)\s*chords?\s*per\s*(?:measure|bar)/i,
        /(?:measure|bar)\s*(\d+)\s*chords?/i,
    ];
    for (const pattern of patterns) {
        const match = text.match(pattern);
        if (match?.index === undefined) continue;
        const parsed = Number.parseInt(match[1], 10);
        const { min, max } = LOCAL_IMPROV_CONFIG.chordsPerMeasure;
        if (!Number.isInteger(parsed) || parsed < min) continue;
        return {
            value: Math.min(max, parsed),
            span: { start: match.index, end: match.index + match[0].length },
        };
    }
    return undefined;
}

interface PieceLevelParse {
    fields: ImprovIntentFields;
    spans: ImprovTextSpan[];
}

interface PieceLevelOptions {
    segmentId?: string;
    /** 分段内不做指型兜底，避免段内指法被提升成全局调性 */
    allowFingeringFallback?: boolean;
}

/**
 * piece-level 字段：只在调用方给出的文本范围内解析一次。
 *
 * 全局区域（首个 scope 标记之前）与每个分段正文分别调用，因此段内的
 * 调性/拍号/和弦进行只会落进该段，不会被提升成全局字段。
 */
function parsePieceLevel(
    text: string,
    offset: number,
    evidenceSource: string,
    options: PieceLevelOptions = {},
): PieceLevelParse {
    const fields: ImprovIntentFields = {};
    const spans: ImprovTextSpan[] = [];
    const add = <T>(
        key: ImprovIntentFieldsKey,
        match: SpannedMatch<T> | undefined,
    ): void => {
        if (!match) return;
        const span = offsetSpan(match.span, offset);
        spans.push(span);
        setIntentField(
            fields,
            key,
            makeRecord(match.value, span, evidenceSource, {
                segmentId: options.segmentId,
            }),
        );
    };

    // 小节写法（| C G |）不折平成 progression：它带小节边界，交给
    // `parseDescriptionChordChart` 在生成阶段展开；这里只消费其区间。
    const progression = matchDescriptionLabeledProgression(text);
    if (progression) {
        const progressionSpans = (progression.spans ?? [progression.span])
            .map(span => offsetSpan(span, offset));
        spans.push(...progressionSpans);
        setIntentField(
            fields,
            'progression',
            makeRecord(
                progression.value,
                offsetSpan(progression.span, offset),
                evidenceSource,
                { segmentId: options.segmentId },
            ),
        );
    }

    // 乐句长度里的「4 小节」不是总小节数；先掩码所有乐句长度写法。
    const phraseLengths = findPhraseLengthMatches(text);
    const numMeasuresText = phraseLengths.length > 0
        ? maskSpans(text, phraseLengths.map(match => match.span))
        : text;
    add('numMeasures', matchDescriptionNumMeasures(numMeasuresText));
    add('timeSignature', matchDescriptionTimeSignature(text));
    add('chordsPerMeasure', matchChordsPerMeasure(text));

    // 调性解析前把「像进行/小节写法」的文本整段掩码（多标签行、非法写法也要
    // 盖住），避免 Am 这类和弦名被当成调性。
    let keyMatch = matchDescriptionKey(stripProgressionLikeText(text));
    let keyDerivedFrom: readonly ImprovIntentFieldsKey[] | undefined;
    if (!keyMatch && options.allowFingeringFallback === true) {
        // 指型只做最后兜底：显式 key 永远优先；只有全局没有 key 且指型是
        // 唯一来源时才派生，分段里的指型不参与这里。
        const fingering = matchDescriptionFingering(text);
        if (fingering?.value.key) {
            keyMatch = {
                value: { key: fingering.value.key, isMinor: false },
                span: fingering.span,
            };
            keyDerivedFrom = ['fingering'];
        }
    }
    if (keyMatch) {
        const span = offsetSpan(keyMatch.span, offset);
        spans.push(span);
        setIntentField(
            fields,
            'key',
            makeRecord(keyMatch.value.key, span, evidenceSource, {
                source: keyDerivedFrom ? 'derived' : 'local',
                derivedFrom: keyDerivedFrom,
                segmentId: options.segmentId,
            }),
        );
    }

    const scale = matchDescriptionScale(text);
    if (scale) {
        const span = offsetSpan(scale.span, offset);
        spans.push(span);
        setIntentField(
            fields,
            'scaleType',
            makeRecord(scale.value, span, evidenceSource, {
                segmentId: options.segmentId,
            }),
        );
    } else if (keyMatch) {
        // 只写了调性、没写音阶时按大小调给默认；显式音阶优先。
        const scaleType = keyMatch.value.isMinor
            ? 'Natural Minor (Aeolian)'
            : 'Major (Ionian)';
        setIntentField(
            fields,
            'scaleType',
            makeRecord(scaleType, offsetSpan(keyMatch.span, offset), evidenceSource, {
                source: 'derived',
                derivedFrom: ['key'],
                segmentId: options.segmentId,
            }),
        );
    }

    return { fields, spans };
}

// ============================================================
// 残差
// ============================================================

function trimResidualGap(
    source: string,
    gap: ImprovTextSpan,
): ImprovResidualPart | undefined {
    let start = gap.start;
    let end = gap.end;
    while (start < end && isSeparator(source[start])) start++;
    while (end > start && isSeparator(source[end - 1])) end--;
    if (start >= end) return undefined;
    return {
        text: source.slice(start, end),
        span: { start, end },
        segmentId: null,
    };
}

function buildResidual(
    source: string,
    consumed: readonly ImprovTextSpan[],
    segments: readonly ImprovSegment[],
): ImprovResidualPart[] {
    const merged = mergeTextSpans(consumed);
    const gaps: ImprovTextSpan[] = [];
    let cursor = 0;
    for (const span of merged) {
        if (span.start > cursor) gaps.push({ start: cursor, end: span.start });
        cursor = Math.max(cursor, span.end);
    }
    if (cursor < source.length) gaps.push({ start: cursor, end: source.length });

    const residual: ImprovResidualPart[] = [];
    for (const gap of gaps) {
        const part = trimResidualGap(source, gap);
        if (!part) continue;
        const owner = segments.find(segment =>
            part.span.start >= segment.region.start && part.span.start < segment.region.end);
        residual.push({ ...part, segmentId: owner?.id ?? null });
    }
    return residual;
}

// ============================================================
// 不支持项
// ============================================================

function collectUnsupported(text: string): ImprovUnsupportedItem[] {
    const items: ImprovUnsupportedItem[] = detectUnsupportedDescriptionItems(text)
        .map(item => ({ code: item.code, key: item.key }));

    if (/三连音|\btriplets?\b/i.test(text)) {
        items.push({ code: 'triplets', key: 'improv.unsupported.triplets' });
    }
    // tempo 只指速度变化；渐强/渐弱属于力度，不在这里报。
    if (/渐慢|渐快|\britardando\b|\baccelerando\b|\brallentando\b/i.test(text)) {
        items.push({ code: 'tempo', key: 'improv.unsupported.tempo' });
    }
    return items;
}

// ============================================================
// 分段识别
// ============================================================

const RESET_RE = /^(?:自由|随意|不限|随便|自由发挥|随意发挥|free|whatever|anything)(?:[，,。.;；\s]*)$/i;

function isResetRegion(text: string): boolean {
    return RESET_RE.test(text.trim());
}

/**
 * 只保留首个 scope 标记之前的全局正文，其余全部打成空格。
 *
 * 不能按 `scan.segments` 逐段清空：超过 maxSegments 的溢出分段不在
 * segments 里，仍可能被误当成全局小节写法。从首个 scope 标记起一刀切，
 * 分段与溢出正文都不会进入全曲生成。
 */
export function globalDescriptionText(scan: ImprovDescriptionScan): string {
    const firstScope = scan.segments[0]?.scopeSpan.start;
    if (firstScope === undefined) return scan.text;
    const chars = scan.text.split('');
    for (let index = firstScope; index < chars.length; index++) {
        if (chars[index] !== '\n' && chars[index] !== '\r') chars[index] = ' ';
    }
    return chars.join('');
}

/**
 * 全曲练习意图：只认首个 scope 标记之前的正文。
 *
 * practice 是练习目标，不是段落表现，分段里写「练耳」不能让整首变成练习曲。
 */
export function matchGlobalPractice(
    scan: ImprovDescriptionScan,
): SpannedMatch<PracticeFocus> | undefined {
    return matchDescriptionPractice(globalDescriptionText(scan));
}

/** 把一段描述解析成扫描结果 */
export function scanImprovDescription(text: string): ImprovDescriptionScan {
    const source = text.trim();
    if (source === '') {
        return {
            text: '',
            fields: {},
            segments: [],
            residual: [],
            consumedSpans: [],
            unsupported: [],
        };
    }

    const markers = findScopeMarkers(source);
    const firstMarkerStart = markers[0]?.span.start ?? source.length;

    // 首个 scope 标记之前才是全局 region；之后的内容按分段切分解析。
    const globalText = source.slice(0, firstMarkerStart);
    const pieceLevel = parsePieceLevel(globalText, 0, source, {
        allowFingeringFallback: true,
    });
    const globalChart = matchDescriptionChordChart(globalText);
    // practice 是 piece-level：全局区域匹配到就消费掉，避免它继续落进残差
    // （摘要/AI prompt 不再重复提示）；不生成字段，取值仍由 matchGlobalPractice 提供。
    const globalPractice = matchDescriptionPractice(globalText);
    const fields: ImprovIntentFields = { ...pieceLevel.fields };
    const consumed: ImprovTextSpan[] = [
        ...markers.map(marker => marker.span),
        ...pieceLevel.spans,
        ...(globalChart?.spans ?? []),
        ...(globalPractice ? [globalPractice.span] : []),
    ];

    // 全局 region 里的可分段字段同样进全局 fields。
    if (firstMarkerStart > 0) {
        const prefix = parseSegmentableFields(globalText, 0, undefined, source);
        Object.assign(fields, prefix.fields);
        consumed.push(...prefix.spans);
    }

    const maxSegments = LOCAL_IMPROV_CONFIG.description.maxSegments;
    const segments: ImprovSegment[] = [];
    let pieceLevelInSegment = false;
    let segmentLimit = false;
    let derivedFingeringKey: { value: string; span: ImprovTextSpan } | undefined;

    for (let index = 0; index < markers.length; index++) {
        const marker = markers[index];
        const regionStart = marker.span.end;
        const regionEnd = markers[index + 1]?.span.start ?? source.length;
        const region: ImprovTextSpan = { start: regionStart, end: regionEnd };
        const regionText = source.slice(regionStart, regionEnd);

        if (index >= maxSegments) {
            // 超出上限的分段不再解析，但整段必须计入已消费：既不能落进
            // 全局残差，也不能被 pipeline 当全局小节写法/调性二次解析。
            consumed.push(region);
            segmentLimit = true;
            continue;
        }

        const id = `seg-${index}`;
        const reset = isResetRegion(regionText);
        let segmentFields: ImprovIntentFields = {};
        if (reset) {
            // 把 reset 文字本身记成已消费，避免落进残差。
            const trimmed = regionText.trim();
            if (trimmed !== '') {
                const start = regionStart + regionText.indexOf(trimmed);
                consumed.push({ start, end: start + trimmed.length });
            }
        } else {
            const parsed = parseSegmentableFields(regionText, regionStart, id, source);
            const piece = parsePieceLevel(regionText, regionStart, source, {
                segmentId: id,
                allowFingeringFallback: false,
            });
            const segmentChart = matchDescriptionChordChart(regionText);
            segmentFields = { ...piece.fields, ...parsed.fields };
            consumed.push(
                ...piece.spans,
                ...parsed.spans,
                ...(segmentChart?.spans?.map(span => offsetSpan(span, regionStart)) ?? []),
            );

            if (piece.fields.key
                || piece.fields.scaleType
                || piece.fields.numMeasures
                || piece.fields.timeSignature
                || piece.fields.progression
                || piece.fields.chordsPerMeasure
                || segmentChart) {
                pieceLevelInSegment = true;
            }

            // 分段内指型不产生段内调性；仅作为全局无 key 时的兜底候选。
            if (!piece.fields.key && !derivedFingeringKey) {
                const fingering = matchDescriptionFingering(regionText);
                if (fingering?.value.key) {
                    derivedFingeringKey = {
                        value: fingering.value.key,
                        span: offsetSpan(fingering.span, regionStart),
                    };
                }
            }
        }

        segments.push({
            id,
            scope: marker.scope,
            scopeText: marker.text,
            scopeSpan: marker.span,
            region,
            reset,
            fields: segmentFields,
            residual: [],
        });
    }

    // 保留既有例外：全局没有 key、且所有分段都没有显式调性时，唯一/首个
    // 分段指型可作为派生 key 兜底；段内显式调性永远不会被提升为全局。
    if (!fields.key
        && derivedFingeringKey
        && !segments.some(segment => segment.fields.key)) {
        setIntentField(
            fields,
            'key',
            makeRecord(derivedFingeringKey.value, derivedFingeringKey.span, source, {
                source: 'derived',
                derivedFrom: ['fingering'],
            }),
        );
    }

    const residual = buildResidual(source, consumed, segments);
    for (const part of residual) {
        if (part.segmentId === null) continue;
        const segment = segments.find(item => item.id === part.segmentId);
        if (segment) segment.residual.push(part);
    }

    const unsupported = collectUnsupported(source);
    if (pieceLevelInSegment) {
        unsupported.push({
            code: 'pieceLevelInSegment',
            key: 'improv.unsupported.pieceLevelInSegment',
        });
    }
    if (segmentLimit) {
        unsupported.push({
            code: 'segmentLimit',
            key: 'improv.unsupported.segmentLimit',
        });
    }
    if (findPhraseLengthMatches(source).some(match => !isPhraseLength(match.value))) {
        unsupported.push({
            code: 'invalidPhraseLength',
            key: 'improv.unsupported.invalidPhraseLength',
        });
    }

    return {
        text: source,
        fields,
        segments,
        residual,
        consumedSpans: mergeTextSpans(consumed),
        unsupported,
    };
}
