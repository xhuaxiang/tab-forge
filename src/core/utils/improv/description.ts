/**
 * description — 本地即兴描述的关键词 matcher。
 *
 * 只做关键词匹配，不做语义理解：同一段文字里出现多个同类词时，取文本中
 * 最先出现的那个；纯函数，无 DOM。
 *
 * 大多数 matcher 返回 `{ value, span }`，供识别层计算已消费区间与残差；
 * 合并成最终字段与生成选项由 `descriptionScan` / `resolveIntent` 负责。
 */

import type {
    FingeringPattern,
    FretRange,
    ImprovTextSpan,
    ImprovUnsupportedItem,
    LocalDensity,
    LocalStyle,
    PracticeFocus,
    Progression,
    ProgressionStep,
    ScaleType,
} from '../../types/improv/index.ts';
import { FINGERING_PATTERNS, PHRASE_LENGTHS } from '../../types/improv/index.ts';
import { LOCAL_IMPROV_CONFIG } from '../../config.ts';
import { t, type MessageKey } from '../../i18n/index.ts';
import { parseKey } from './pitch.ts';
import {
    parseProgressionText,
    parseProgressionToken,
} from './progression.ts';

export interface DescriptionKeyword<T> {
    pattern: RegExp;
    value: T;
}

/** 命中值 + 原文区间（0-based、`[start, end)`） */
export interface SpannedMatch<T> {
    value: T;
    /** 整体边界；用于证据展示 */
    span: ImprovTextSpan;
    /**
     * 实际消费的精确区间；多行/多段命中时可能有多个。
     * 缺省时退回 `[span]`。
     */
    spans?: readonly ImprovTextSpan[];
}

/**
 * 命中关键词并保留区间。
 *
 * 只用于本地关键词表；正则不要带 `g`，否则 `match` 的 `lastIndex` 会串状态。
 */
export function findFirstSpanned<T>(
    text: string,
    keywords: readonly DescriptionKeyword<T>[],
): SpannedMatch<T> | undefined {
    let bestIndex = Number.POSITIVE_INFINITY;
    let best: SpannedMatch<T> | undefined;
    for (const keyword of keywords) {
        const match = text.match(keyword.pattern);
        if (match?.index !== undefined && match.index < bestIndex) {
            bestIndex = match.index;
            best = {
                value: keyword.value,
                span: { start: match.index, end: match.index + match[0].length },
            };
        }
    }
    return best;
}

// 英文关键词统一加词边界，避免 `rocky` 误命中 `Rock`。
// 这是有意的误命中修正（`rocky/bluesy/jazzier` 不再产生字段），
// 不是关键词表扩展；中文与英文相邻时 `\b` 仍然成立（中文是非 \w 字符）。
const STYLE_KEYWORDS: readonly DescriptionKeyword<LocalStyle>[] = [
    { pattern: /爵士|\bjazz\b/i, value: 'Jazz' },
    { pattern: /布鲁斯|蓝调|\bblues\b/i, value: 'Blues' },
    { pattern: /摇滚|\brock\b/i, value: 'Rock' },
    { pattern: /民谣|\bfolk\b/i, value: 'Folk' },
    { pattern: /古典|\bclassical\b/i, value: 'Classical' },
];

const DENSITY_KEYWORDS: readonly DescriptionKeyword<LocalDensity>[] = [
    {
        pattern: /高密度|密度\s*高|密集|密一点|多音|音符多|\bhigh density\b|\bdense\b|\bbusy\b/i,
        value: '高',
    },
    {
        pattern: /低密度|密度\s*低|稀疏|少音|音符少|长音(?!收尾|结束|结尾)|\blow density\b|\bsparse\b/i,
        value: '低',
    },
    {
        pattern: /中密度|密度\s*中|中等|适中|\bmedium density\b|\bmoderate\b/i,
        value: '中',
    },
];

const SCALE_KEYWORDS: readonly DescriptionKeyword<ScaleType>[] = [
    {
        pattern: /自然小调|小调音阶|\baeolian\b|爱奥尼亚/i,
        value: 'Natural Minor (Aeolian)',
    },
    {
        pattern: /和声小调|\bharmonic minor\b/i,
        value: 'Harmonic Minor',
    },
    {
        pattern: /大调五声|五声大调|大调五声音阶|\bmajor pentatonic\b/i,
        value: 'Pentatonic Major',
    },
    {
        pattern: /小调五声|五声小调|小调五声音阶|\bminor pentatonic\b/i,
        value: 'Pentatonic Minor',
    },
    {
        pattern: /蓝调音阶|布鲁斯音阶|\bblues scale\b/i,
        value: 'Blues',
    },
    {
        pattern: /多利亚|\bdorian\b/i,
        value: 'Dorian',
    },
    {
        pattern: /混合利底亚|\bmixolydian\b/i,
        value: 'Mixolydian',
    },
    {
        pattern: /大调音阶|自然大调|\bionian\b|伊奥尼亚/i,
        value: 'Major (Ionian)',
    },
];

/** 描述里的风格关键词（取最早出现的） */
export function matchDescriptionStyle(text: string): SpannedMatch<LocalStyle> | undefined {
    return findFirstSpanned(text, STYLE_KEYWORDS);
}

/** 描述里的密度关键词（取最早出现的） */
export function matchDescriptionDensity(text: string): SpannedMatch<LocalDensity> | undefined {
    return findFirstSpanned(text, DENSITY_KEYWORDS);
}

/** 描述里的音阶关键词（取最早出现的） */
export function matchDescriptionScale(text: string): SpannedMatch<ScaleType> | undefined {
    return findFirstSpanned(text, SCALE_KEYWORDS);
}

/** 描述里的小节数（已夹到本地配置范围），保留命中区间 */
export function matchDescriptionNumMeasures(
    text: string,
): SpannedMatch<number> | undefined {
    const match = text.match(/(\d+)\s*(?:小节|measures?|bars?)/i);
    if (match?.index === undefined) return undefined;
    const parsed = Number.parseInt(match[1], 10);
    if (!Number.isInteger(parsed) || parsed <= 0) return undefined;
    const { min, max } = LOCAL_IMPROV_CONFIG.numMeasures;
    return {
        value: Math.max(min, Math.min(max, parsed)),
        span: { start: match.index, end: match.index + match[0].length },
    };
}

/** 描述里受支持的拍号，保留命中区间 */
export function matchDescriptionTimeSignature(
    text: string,
): SpannedMatch<string> | undefined {
    const match = text.match(/(\d{1,2})\s*\/\s*(\d{1,2})/);
    if (match?.index === undefined) return undefined;
    const signature = `${Number(match[1])}/${Number(match[2])}`;
    if (!LOCAL_IMPROV_CONFIG.timeSignatures.includes(signature)) return undefined;
    return {
        value: signature,
        span: { start: match.index, end: match.index + match[0].length },
    };
}

/**
 * 解析描述里的调性。
 *
 * 支持 `D大调` / `a小调` / `C调` / `F# minor` / 独立的 `Am`。
 * 单独的 `D` 不解析——太容易和普通英文单词撞车。
 */
export function matchDescriptionKey(
    text: string,
): SpannedMatch<{ key: string; isMinor: boolean }> | undefined {
    const withMode = text.match(
        /(?:^|[^A-Za-z])([A-Ga-g])([#b]?)\s*(大调|小调|调|major|minor|maj|min)(?![A-Za-z])/i,
    );
    if (withMode?.index !== undefined) {
        const isMinor = /小调|minor|min/i.test(withMode[3]);
        const parsed = parseKey(
            `${withMode[1].toUpperCase()}${withMode[2] ?? ''}${isMinor ? 'm' : ''}`,
        );
        if (parsed) {
            const letterOffset = withMode[0].indexOf(withMode[1]);
            return {
                value: { key: parsed.key, isMinor },
                span: {
                    start: withMode.index + (letterOffset >= 0 ? letterOffset : 0),
                    end: withMode.index + withMode[0].length,
                },
            };
        }
    }

    // 独立的 Am / F#m 这类写法；只认大写字母开头，避免把英文 "am" 当调性。
    const minorChord = text.match(/(?:^|[^A-Za-z])([A-G])([#b]?)m(?![A-Za-z])/);
    if (minorChord?.index !== undefined) {
        const parsed = parseKey(`${minorChord[1]}${minorChord[2] ?? ''}m`);
        if (parsed) {
            const letterOffset = minorChord[0].indexOf(minorChord[1]);
            return {
                value: { key: parsed.key, isMinor: true },
                span: {
                    start: minorChord.index + (letterOffset >= 0 ? letterOffset : 0),
                    end: minorChord.index + minorChord[0].length,
                },
            };
        }
    }

    return undefined;
}

const FRET_RANGE_PATTERNS: readonly RegExp[] = [
    /(\d{1,2})\s*(?:品)?\s*(?:[-–—~]|到|至)\s*(\d{1,2})\s*品/g,
    /(?:把位|品位)[^0-9]{0,12}(\d{1,2})\s*(?:[-–—~]|到|至)\s*(\d{1,2})/g,
];

/** 与 {@link parseDescriptionFretRange} 相同，但保留命中区间 */
export function matchDescriptionFretRange(
    text: string,
): SpannedMatch<FretRange> | undefined {
    const playability = LOCAL_IMPROV_CONFIG.playability;

    for (const pattern of FRET_RANGE_PATTERNS) {
        for (const match of text.matchAll(pattern)) {
            if (match.index === undefined) continue;
            let min = Number(match[1]);
            let max = Number(match[2]);
            if (!Number.isInteger(min) || !Number.isInteger(max)) continue;
            if (min > max) [min, max] = [max, min];
            min = Math.max(playability.fretMin, Math.min(playability.fretMax, min));
            max = Math.max(playability.fretMin, Math.min(playability.fretMax, max));
            return {
                value: { min, max },
                span: { start: match.index, end: match.index + match[0].length },
            };
        }
    }
    return undefined;
}

/**
 * 解析描述里的把位范围，如 `7-10品`、`8–13 品`、`把位固定在 8 到 13 品`。
 *
 * 只认带范围连接词的写法；单个品位数字不构成锁定范围。
 */
export function parseDescriptionFretRange(text: string): FretRange | null {
    return matchDescriptionFretRange(text)?.value ?? null;
}

/**
 * 解析标准五型指法，如 `C 的 La 指型`、`A小调 Mi型`、`用 La 指型`。
 *
 * 调性前缀可省略；只在正文其他地方没写调性时作为兜底
 * （`C的la指型` 里的 C 会被拿来补 key）。本地只认五型，CAGED 命名
 * （C/A/G/E/D 型）留给 AI 需求解析。
 */
export function matchDescriptionFingering(
    text: string,
): SpannedMatch<{ fingering: FingeringPattern; key?: string }> | undefined {
    const match = text.match(
        /(?:^|[^A-Za-z])\s*(?:([A-Ga-g])([#b]?)?\s*(?:的|大调|小调|调|maj(?:or)?|m(?:in(?:or)?)?)?\s*)?(Mi|Sol|La|Si|Re)\s*(?:指型|型)/i,
    );
    if (!match || match.index === undefined) return undefined;

    const rawPattern = match[3].toLowerCase();
    const fingering = FINGERING_PATTERNS.find(
        pattern => pattern.toLowerCase() === rawPattern,
    );
    if (!fingering) return undefined;

    const keyLetter = match[1]?.toUpperCase();
    const key = keyLetter
        ? parseKey(`${keyLetter}${match[2] ?? ''}`)?.key
        : undefined;

    // 正则开头的边界字符可能是前面的中文/空格，span 从实际 token 起算。
    const tokenText = match[1] ?? match[3];
    const tokenOffset = match[0].lastIndexOf(tokenText);
    const start = match.index + (tokenOffset >= 0 ? tokenOffset : 0);
    return {
        value: key ? { fingering, key } : { fingering },
        span: { start, end: match.index + match[0].length },
    };
}

const PRACTICE_PATTERNS: readonly DescriptionKeyword<PracticeFocus>[] = [
    { pattern: /熟悉指板|熟悉把位|指板练习|把位练习/, value: 'fretboard' },
    { pattern: /找音感|音感|听音|唱名|练耳/, value: 'ear' },
    { pattern: /练推弦|练揉弦|击勾弦|滑弦|技巧练习/, value: 'technique' },
    { pattern: /热身|\bwarmup\b/i, value: 'warmup' },
];

/**
 * 解析练习意图。`熟悉指板` 优先级最高：同一句里既说指板又说音感时，
 * 先保证「音弹得清楚、把位不乱跑」，再谈听感。
 */
export function matchDescriptionPractice(
    text: string,
): SpannedMatch<PracticeFocus> | undefined {
    for (const keyword of PRACTICE_PATTERNS) {
        const match = text.match(keyword.pattern);
        if (match?.index !== undefined) {
            return {
                value: keyword.value,
                span: { start: match.index, end: match.index + match[0].length },
            };
        }
    }
    return undefined;
}

export type UnsupportedDescriptionCode = 'caged' | 'naturalNotes';

export interface UnsupportedDescriptionItem {
    code: UnsupportedDescriptionCode;
    key: MessageKey;
}

/**
 * 识别当前本地引擎不支持、但用户明确写出来的需求（结构化）。
 *
 * 调用方若要按 code 过滤（如 AI 已翻译 CAGED 后不再重复提示），用这个；
 * 只展示文案时用 detectUnsupportedDescription。
 */
export function detectUnsupportedDescriptionItems(text: string): UnsupportedDescriptionItem[] {
    const unsupported: UnsupportedDescriptionItem[] = [];

    // 前置边界：避免把五型里的 `Re型` 当成 CAGED 的 E 型
    if (/(?:^|[^A-Za-z])[A-EG]\s*型|CAGED/i.test(text)) {
        unsupported.push({ code: 'caged', key: 'improv.unsupported.caged' });
    }
    if (/自然音(?!阶)|只用白键|不要\s*[A-G][#b]|不要[^。；;\n]{0,6}[升降]|落在\s*[A-G]\s*[-–]\s*[A-G]\s*(?:这些|之间|范围|内|上)/i.test(text)) {
        unsupported.push({ code: 'naturalNotes', key: 'improv.unsupported.naturalNotes' });
    }

    return unsupported;
}

/** 不支持项文案：数字来自 config / 常量，避免 i18n 文案里写死上限 */
export function unsupportedDescriptionText(item: ImprovUnsupportedItem): string {
    if (item.code === 'segmentLimit') {
        return t(item.key, { count: LOCAL_IMPROV_CONFIG.description.maxSegments });
    }
    if (item.code === 'invalidPhraseLength') {
        return t(item.key, { lengths: PHRASE_LENGTHS.join('/') });
    }
    return t(item.key);
}

/** 识别不支持项并按当前界面语言返回文案（默认 zh-CN 与旧输出逐字一致） */
export function detectUnsupportedDescription(text: string): string[] {
    return detectUnsupportedDescriptionItems(text).map(unsupportedDescriptionText);
}

/** 散文片段：含中文，或全小写英文（如 then / and then）。 */
function isProsePart(part: string): boolean {
    const trimmed = part.trim();
    if (trimmed === '') return true;
    return /[一-鿿]/.test(trimmed) || /^[a-z\s]+$/.test(trimmed);
}

interface LabeledProgression {
    steps: Progression;
    /** 标签结束位置（正文起点） */
    bodyStart: number;
    /** 已消费的正文长度 */
    consumed: number;
}

const PROGRESSION_LABEL = /(?:和弦(?:进行)?|chords?|progression)\s*[:：]?\s*/i;
const LABEL_TOKEN = /[^\s,;，、|–—\-]+/g;
/** 标签正文里一出现就说明和弦列表已结束的短语（调性 / 把位） */
const OPTION_PHRASES: readonly RegExp[] = [
    /\d{1,2}\s*(?:品)?\s*(?:[-–—~]|到|至)\s*\d{1,2}\s*品/,
    /(?:^|[^A-Za-z])[A-Ga-g][#b]?\s*(?:大调|小调|调|major|minor|maj|min)(?![A-Za-z0-9])/i,
];

function optionPhraseStart(text: string): number {
    let best = -1;
    for (const pattern of OPTION_PHRASES) {
        const match = pattern.exec(text);
        if (match?.index !== undefined && (best < 0 || match.index < best)) {
            best = match.index;
        }
    }
    return best;
}

/**
 * 标签进行只吃「连续合法的和弦 token」。
 *
 * 这样 `和弦进行：C G Am F、D 大调` 只取前面的进行，`D 大调` 留给调性
 * 解析；也不会因为行尾还有把位范围而整组作废。第一段若以英文散文结尾，
 * 允许取至少两个合法 token 的前缀。
 */
function parseLabeledProgression(line: string): LabeledProgression | undefined {
    const label = PROGRESSION_LABEL.exec(line);
    if (!label) return undefined;

    const bodyStart = label.index + label[0].length;
    const rawBody = line.slice(bodyStart);
    const stops = [rawBody.search(/[。；;]/), optionPhraseStart(rawBody)]
        .filter(index => index >= 0);
    const body = stops.length > 0
        ? rawBody.slice(0, Math.min(...stops))
        : rawBody;

    const steps: ProgressionStep[] = [];
    let consumed = 0;
    for (const clause of body.matchAll(/[^，,、]+/g)) {
        const clauseText = clause[0];
        const clauseStart = clause.index ?? 0;
        const tokens = Array.from(clauseText.matchAll(LABEL_TOKEN));
        if (tokens.length === 0) continue;

        const parsed: ProgressionStep[] = [];
        let lastValidEnd = clauseStart;
        let allValid = true;
        for (const token of tokens) {
            const step = parseProgressionToken(token[0]);
            if (step === null) {
                allValid = false;
                break;
            }
            parsed.push(step);
            lastValidEnd = clauseStart + (token.index ?? 0) + token[0].length;
        }

        if (allValid) {
            steps.push(...parsed);
            consumed = clauseStart + clauseText.length;
            continue;
        }

        if (steps.length === 0 && parsed.length >= 2) {
            steps.push(...parsed);
            consumed = lastValidEnd;
        }
        break;
    }

    if (steps.length === 0) return undefined;
    return { steps, bodyStart, consumed };
}

interface ChartLine {
    bars: ProgressionStep[][];
    /** 本行所有和弦 token 的并集边界（证据展示用） */
    span: ImprovTextSpan;
    /** 本行每个和弦片段实际消费的区间 */
    spans: ImprovTextSpan[];
}

interface ChartPart {
    text: string;
    start: number;
    end: number;
}

function splitChartParts(line: string): ChartPart[] {
    const parts: ChartPart[] = [];
    let offset = 0;
    for (const text of line.split('|')) {
        parts.push({ text, start: offset, end: offset + text.length });
        offset += text.length + 1;
    }
    return parts;
}

/**
 * 解析单行小节写法；spans 只覆盖各和弦片段本身。
 *
 * 前后的散文（如 `先来 | C G | 收尾` 里的「先来/收尾」）不计入 span，
 * 供调用方区分「已消费」与残差。
 */
function parseChartLine(line: string, lineStart: number): ChartLine | null {
    if (!line.includes('|')) return null;
    const parts = splitChartParts(line);
    const lineBars: ProgressionStep[][] = [];
    const spans: ImprovTextSpan[] = [];
    let malformed = false;

    for (const part of parts) {
        const trimmed = part.text.trim();
        if (trimmed === '') continue;
        const parsed = parseProgressionText(trimmed);
        if (parsed) {
            lineBars.push([...parsed]);
            const trimStart = part.text.length - part.text.trimStart().length;
            const trimEnd = part.text.trimEnd().length;
            spans.push({
                start: lineStart + part.start + trimStart,
                end: lineStart + part.start + trimEnd,
            });
        } else if (!isProsePart(trimmed)) {
            malformed = true;
            break;
        }
    }
    if (malformed || lineBars.length === 0) return null;

    return {
        bars: lineBars,
        span: {
            start: Math.min(...spans.map(span => span.start)),
            end: Math.max(...spans.map(span => span.end)),
        },
        spans,
    };
}

function forEachLine(
    text: string,
    visit: (line: string, lineStart: number) => boolean | void,
): void {
    let lineStart = 0;
    while (lineStart <= text.length) {
        const newline = text.indexOf('\n', lineStart);
        const lineEnd = newline < 0 ? text.length : newline;
        const raw = text.slice(lineStart, lineEnd);
        const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
        if (visit(line, lineStart) === true) return;
        if (newline < 0) return;
        lineStart = newline + 1;
    }
}

/** 与 {@link parseDescriptionChordChart} 相同，但保留命中区间 */
export function matchDescriptionChordChart(
    text: string,
): SpannedMatch<ProgressionStep[][]> | undefined {
    const bars: ProgressionStep[][] = [];
    const spans: ImprovTextSpan[] = [];
    let start = Number.POSITIVE_INFINITY;
    let end = -1;

    forEachLine(text, (line, lineStart) => {
        const parsed = parseChartLine(line, lineStart);
        if (!parsed) return;
        bars.push(...parsed.bars);
        spans.push(...parsed.spans);
        start = Math.min(start, parsed.span.start);
        end = Math.max(end, parsed.span.end);
    });

    if (bars.length === 0) return undefined;
    return { value: bars, span: { start, end }, spans };
}

/**
 * 从一段描述里提取小节写法，如 `... 在 | C G | Am F | 内 ...`。
 *
 * 按 `|` 切分：能解析的是和弦组，散文片段跳过；既不是和弦也不是散文
 * （如 `| C | H |` 里的 H）说明写法有误，整行作废，避免静默丢半张表。
 * 单边小节线与跨行续写也按同一规则处理。
 */
export function parseDescriptionChordChart(
    text: string,
): ProgressionStep[][] | null {
    return matchDescriptionChordChart(text)?.value ?? null;
}

/** 只匹配带「和弦进行」标签的写法，不把小节写法折平成进行 */
export function matchDescriptionLabeledProgression(
    text: string,
): SpannedMatch<Progression> | undefined {
    let labeled: SpannedMatch<Progression> | undefined;
    forEachLine(text, (line, lineStart) => {
        const parsed = parseLabeledProgression(line);
        if (!parsed) return;
        const label = PROGRESSION_LABEL.exec(line);
        if (!label) return;
        labeled = {
            value: parsed.steps,
            span: {
                start: lineStart + label.index,
                end: lineStart + parsed.bodyStart + parsed.consumed,
            },
        };
        return true;
    });
    return labeled;
}

/**
 * 掩掉「像和弦进行/小节写法」的文本，供调性解析前使用（长度不变）。
 *
 * 与旧 `stripProgressionText` 同口径：每行先去掉标签进行（含它消费的
 * 正文），再把该行首个与最后一个 `|` 之间的内容整段掩掉。非法小节写法
 * 同样会被掩掉，避免其中的 `Am` 被误当成调性。
 */
export function stripProgressionLikeText(text: string): string {
    const chars = text.split('');
    let lineStart = 0;

    while (lineStart <= text.length) {
        const newline = text.indexOf('\n', lineStart);
        const lineEnd = newline < 0 ? text.length : newline;
        const raw = text.slice(lineStart, lineEnd);
        const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
        const masked = new Array<boolean>(line.length).fill(false);

        const label = PROGRESSION_LABEL.exec(line);
        if (label) {
            const bodyStart = label.index + label[0].length;
            const parsed = parseLabeledProgression(line);
            const consumedEnd = parsed
                ? parsed.bodyStart + parsed.consumed
                : bodyStart;
            for (let index = label.index; index < Math.min(consumedEnd, line.length); index++) {
                masked[index] = true;
            }
        }

        let firstPipe = -1;
        let lastPipe = -1;
        for (let index = 0; index < line.length; index++) {
            if (masked[index] || line[index] !== '|') continue;
            if (firstPipe < 0) firstPipe = index;
            lastPipe = index;
        }
        if (firstPipe >= 0) {
            for (let index = firstPipe; index <= lastPipe; index++) masked[index] = true;
        }

        for (let index = 0; index < line.length; index++) {
            if (masked[index]) chars[lineStart + index] = ' ';
        }
        if (newline < 0) break;
        lineStart = newline + 1;
    }

    return chars.join('');
}

/**
 * 兼容旧调用的进行 matcher：先取标签进行，再把小节写法折平。
 *
 * 识别层已改为「标签进行」与「小节写法」分开消费（见
 * `matchDescriptionLabeledProgression` / `matchDescriptionChordChart`），
 * 这里仅保留给 matcher 单测，不再进入 scan。
 */
export function matchDescriptionProgression(
    text: string,
): SpannedMatch<Progression> | undefined {
    const labeled = matchDescriptionLabeledProgression(text);
    if (labeled) return labeled;

    const chart = matchDescriptionChordChart(text);
    if (chart) {
        return { value: chart.value.flat(), span: chart.span, spans: chart.spans };
    }
    return undefined;
}

/** 合并重叠/相邻区间，保持 start 升序 */
export function mergeTextSpans(spans: readonly ImprovTextSpan[]): ImprovTextSpan[] {
    const sorted = spans
        .filter(span => span.end > span.start)
        .map(span => ({ start: span.start, end: span.end }))
        .sort((a, b) => a.start - b.start || a.end - b.end);

    const merged: ImprovTextSpan[] = [];
    for (const span of sorted) {
        const last = merged[merged.length - 1];
        if (last && span.start <= last.end) {
            last.end = Math.max(last.end, span.end);
        } else {
            merged.push(span);
        }
    }
    return merged;
}

/**
 * 把已消费区间替换成空格（长度不变），用于在剩余文本上继续匹配。
 *
 * 只掩码，不删除：所有正则的命中下标仍对应原文，span 可直接复用。
 */
export function maskSpans(text: string, spans: readonly ImprovTextSpan[]): string {
    if (spans.length === 0) return text;
    const chars = text.split('');
    for (const span of mergeTextSpans(spans)) {
        const start = Math.max(0, Math.min(chars.length, span.start));
        const end = Math.max(start, Math.min(chars.length, span.end));
        for (let index = start; index < end; index++) chars[index] = ' ';
    }
    return chars.join('');
}

