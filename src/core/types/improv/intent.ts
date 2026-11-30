/**
 * intent — 即兴描述识别层的中间数据（纯类型与枚举常量）。
 *
 * 识别层只描述「用户说了什么」，不描述生成器该怎么调：这里的字段与取值
 * 不进入 `ImprovOptions`，v1 只做识别、存证与展示。AI 与本地正则共用
 * 同一套结构，差异只体现在 `provenance.source`。
 *
 * 所有 span 均为 0-based、`[start, end)` 左闭右开，坐标对应
 * `ImprovDescriptionScan.text`（即 trim 后的原文）。
 */

import type { MessageKey } from '../../i18n/index.ts';
import type { Progression } from './harmony.ts';
import type {
    FingeringPattern,
    FretRange,
    ImprovBriefOptions,
    ImprovOptions,
    LocalDensity,
    LocalStyle,
    ScaleType,
} from './options.ts';
import type { MelodicContour } from './plan.ts';

// ============================================================
// 意图组（方案 A：纯枚举嵌套）
// ============================================================

// —— rhythm ——

export const RHYTHM_FEELS = ['straight', 'swing', 'shuffle'] as const;
export type RhythmFeel = (typeof RHYTHM_FEELS)[number];

export const RHYTHM_SUBDIVISIONS = ['eighth', 'sixteenth'] as const;
export type RhythmSubdivision = (typeof RHYTHM_SUBDIVISIONS)[number];

export const SYNC_LEVELS = ['none', 'light', 'medium', 'heavy'] as const;
export type SyncLevel = (typeof SYNC_LEVELS)[number];

export interface RhythmIntent {
    /** 律动感 */
    feel?: RhythmFeel;
    /** 基本细分 */
    subdivision?: RhythmSubdivision;
    /** 切分倾向（可选子键） */
    syncopation?: SyncLevel;
}

// —— dynamics ——

export const DYNAMIC_LEVELS = ['soft', 'normal', 'strong'] as const;
export type DynamicLevel = (typeof DYNAMIC_LEVELS)[number];

export const DYNAMIC_CONTRASTS = ['flat', 'moderate', 'strong'] as const;
export type DynamicContrast = (typeof DYNAMIC_CONTRASTS)[number];

export const ACCENT_PLACEMENTS = ['strongBeats', 'offbeats', 'phraseStarts'] as const;
export type AccentPlacement = (typeof ACCENT_PLACEMENTS)[number];

export interface DynamicsIntent {
    /** 整体力度 */
    level?: DynamicLevel;
    /** 力度起伏 */
    contrast?: DynamicContrast;
    /** 重音落点（可选子键） */
    accents?: readonly AccentPlacement[];
}

// —— nonChordTones ——

export const NON_CHORD_POLICIES = ['strict', 'moderate', 'free'] as const;
export type NonChordTonePolicy = (typeof NON_CHORD_POLICIES)[number];

export interface NonChordToneIntent {
    policy?: NonChordTonePolicy;
}

// —— phrase ——

export const PHRASE_LENGTHS = [1, 2, 4] as const;
export type PhraseLength = (typeof PHRASE_LENGTHS)[number];

export const PHRASE_ENDINGS = ['resolve', 'open', 'long'] as const;
export type PhraseEnding = (typeof PHRASE_ENDINGS)[number];

export interface PhraseIntent {
    /** 每句小节数 */
    lengthMeasures?: PhraseLength;
    /** 旋律轮廓 */
    contour?: MelodicContour;
    /** 问答/呼应结构 */
    questionAnswer?: boolean;
    /** 收束方式 */
    ending?: PhraseEnding;
}

/** 意图组字段键（与现有 brief 字段一起组成 `ImprovIntentFields`） */
export const IMPROV_INTENT_GROUP_KEYS = [
    'rhythm',
    'dynamics',
    'nonChordTones',
    'phrase',
] as const;
export type ImprovIntentGroupKey = (typeof IMPROV_INTENT_GROUP_KEYS)[number];

// ============================================================
// 来源、证据与字段记录
// ============================================================

/**
 * 字段来源。
 *
 * - `local`：本地正则显式命中
 * - `ai`：AI 从残差补充
 * - `derived`：本地派生（如由 `key` 推导默认 `scaleType`）
 * - `ui`：界面当前值（最低优先级）
 *
 * 合并优先级：`local` > `ai` > `derived` > `ui`。
 */
export type ImprovFieldSource = 'local' | 'ai' | 'derived' | 'ui';

/** 原文区间，0-based、`[start, end)` */
export interface ImprovTextSpan {
    start: number;
    end: number;
}

/** brief 侧字段键（沿用 `ImprovBriefOptions` 的键） */
export type ImprovBriefFieldKey = keyof ImprovBriefOptions;

/** 识别层全部字段键：brief 字段 + 四组意图 */
export type ImprovFieldKey = ImprovBriefFieldKey | ImprovIntentGroupKey;

/** 单个字段/组的来源与证据 */
export interface ImprovFieldProvenance {
    source: ImprovFieldSource;
    /** 证据原文；必须是 `ImprovDescriptionScan.text` 的子串 */
    evidence?: string;
    /** 证据在 `ImprovDescriptionScan.text` 里的区间 */
    span?: ImprovTextSpan;
    /** 派生来源（如 `scaleType` 由 `key` 派生） */
    derivedFrom?: readonly ImprovFieldKey[];
    /** 所属分段 id；全局字段为 undefined */
    segmentId?: string;
}

/**
 * 字段值 + 来源。
 *
 * 意图组可携带 `subkeyProvenance`：组内子键可能分别来自本地与 AI，
 * 合并时按子键取优先级最高的来源，证据仍按组汇总展示。
 */
export interface ImprovFieldRecord<T> {
    value: T;
    provenance: ImprovFieldProvenance;
    subkeyProvenance?: Partial<Record<Extract<keyof T, string>, ImprovFieldProvenance>>;
}

/**
 * 识别层字段全集。
 *
 * 现有字段沿用 `ImprovBriefOptions` 的键与值类型；四组意图为新增字段。
 * 子键缺省表示「未提及」，不代表默认值。
 */
export interface ImprovIntentFields {
    numMeasures?: ImprovFieldRecord<number>;
    key?: ImprovFieldRecord<string>;
    scaleType?: ImprovFieldRecord<ScaleType>;
    style?: ImprovFieldRecord<LocalStyle>;
    density?: ImprovFieldRecord<LocalDensity>;
    timeSignature?: ImprovFieldRecord<string>;
    fingering?: ImprovFieldRecord<FingeringPattern>;
    fretRange?: ImprovFieldRecord<FretRange>;
    progression?: ImprovFieldRecord<Progression>;
    chordsPerMeasure?: ImprovFieldRecord<number>;

    rhythm?: ImprovFieldRecord<RhythmIntent>;
    dynamics?: ImprovFieldRecord<DynamicsIntent>;
    nonChordTones?: ImprovFieldRecord<NonChordToneIntent>;
    phrase?: ImprovFieldRecord<PhraseIntent>;
}

/** 生成器 v1 不消费的意图组字段（供后续版本/摘要使用） */
export type ImprovIntentExtensions = Pick<
    ImprovIntentFields,
    ImprovIntentGroupKey
>;

// ============================================================
// 分段与扫描结果
// ============================================================

/**
 * 分段作用域。
 *
 * 文本里的数字按用户口径记 1-based；解析成小节区间时再转 0-based。
 */
export type ImprovSegmentScopeSpec =
    | { kind: 'firstN'; count: number }
    | { kind: 'lastN'; count: number }
    | { kind: 'measureRange'; start: number; end: number }
    | { kind: 'measure'; measure: number }
    | { kind: 'fromMeasure'; start: number }
    | { kind: 'afterPrevious' };

/** 未被任何字段消费的残差片段 */
export interface ImprovResidualPart {
    text: string;
    span: ImprovTextSpan;
    /** 所属分段 id；全局残差为 null */
    segmentId: string | null;
}

/** 文本中识别出的一个分段及其字段 */
export interface ImprovSegment {
    id: string;
    scope: ImprovSegmentScopeSpec;
    /** scope 标记原文（如「前 4 小节」） */
    scopeText: string;
    /** scope 标记区间 */
    scopeSpan: ImprovTextSpan;
    /** 该段正文区间（scope 标记之后、下一个 scope 标记之前） */
    region: ImprovTextSpan;
    /** true = 「后面自由/其余随意/不限」，清空继承值 */
    reset: boolean;
    fields: ImprovIntentFields;
    /** 落在该段正文里的残差 */
    residual: ImprovResidualPart[];
}

/** 本地识别的不支持项 code */
export type ImprovUnsupportedCode =
    | 'caged'
    | 'naturalNotes'
    | 'triplets'
    | 'tempo'
    | 'pieceLevelInSegment'
    | 'invalidPhraseLength'
    | 'segmentLimit';

/** 不支持项；`key` 为界面文案 key（数字上限由调用处按 config 传入） */
export interface ImprovUnsupportedItem {
    code: ImprovUnsupportedCode;
    key: MessageKey;
}

/** `scanImprovDescription` 的输出：原文 + 字段 + 分段 + 残差 */
export interface ImprovDescriptionScan {
    /** trim 后的原文；所有 span 相对这个字符串 */
    text: string;
    /**
     * piece-level 字段，以及首个 scope 标记之前的可分段字段，始终在这里。
     * 有显式分段时，各段正文内的可分段字段只出现在 `segments[].fields`。
     */
    fields: ImprovIntentFields;
    segments: ImprovSegment[];
    residual: ImprovResidualPart[];
    /** 实际消费的精确区间（已合并）；用于残差校验与测试，不用字段证据 span 代替 */
    consumedSpans: ImprovTextSpan[];
    unsupported: ImprovUnsupportedItem[];
}

// ============================================================
// 解析后的计划
// ============================================================

/** 合并后的分段：作用域已解析成 0-based 小节区间 */
export interface ResolvedImprovSegment {
    id: string;
    scope: ImprovSegmentScopeSpec;
    /** 0-based，含 */
    startMeasure: number;
    /** 0-based，不含 */
    endMeasure: number;
    reset: boolean;
    /** reset 段不继承全局字段 */
    inheritsGlobal: boolean;
    /** 段内显式字段 */
    fields: ImprovIntentFields;
    /** 全局 + 段内字段合并后的最终值（reset 段只含段内值） */
    effectiveFields: ImprovIntentFields;
}

/** 分段重叠：后写段覆盖先写段 */
export interface ImprovConflict {
    winnerId: string;
    loserId: string;
    /** 重叠区间，0-based、`[start, end)` */
    startMeasure: number;
    endMeasure: number;
}

export type ImprovPlanWarningCode =
    | 'segmentOutOfRange'
    | 'segmentClamped'
    | 'aiEvidenceDropped'
    | 'aiFieldDropped'
    | 'aiSegmentFieldUnsupported';

export interface ImprovPlanWarning {
    code: ImprovPlanWarningCode;
    /** 结构化文案 key；界面按当前语言取文案 */
    messageKey: MessageKey;
    /** 英文调试信息，不直接展示 */
    message: string;
    segmentId?: string;
}

/** `resolveImprovPlan` 的输出：可直接交给 v2 接线或摘要展示 */
export interface ImprovPlan {
    /** 全局字段（按四级优先级合并后） */
    fields: ImprovIntentFields;
    segments: ResolvedImprovSegment[];
    conflicts: ImprovConflict[];
    warnings: ImprovPlanWarning[];
    /** 每个小节最终生效的段 id（0-based；null = 无分段覆盖） */
    measureOwners: readonly (string | null)[];
    /** 原始扫描结果（残差/unsupported 仍在这里） */
    scan: ImprovDescriptionScan;
}

/** 已识别但当前生成器 v1 不消费的字段 */
export interface ImprovDroppedField {
    /** 字段路径，如 `rhythm.feel` / `segments[seg-0].phrase.contour` */
    path: string;
    value: unknown;
    source: ImprovFieldSource;
}

/** `buildGenerationOptions` 的输出 */
export interface ImprovGenerationOptions {
    /** v1 生成器可消费的选项 */
    options: Partial<ImprovOptions>;
    /** 未消费的意图组字段（供 v2/摘要） */
    extensions: ImprovIntentExtensions;
    /** 未消费的分段 */
    segments: readonly ResolvedImprovSegment[];
    /** 已识别但 v1 未消费的字段路径 */
    dropped: ImprovDroppedField[];
    /** 是否展开了描述里的全局小节写法（`| C G | Am F |`） */
    descriptionChartExpanded: boolean;
}

// ============================================================
// AI 输入契约（调用方负责请求；这里只定义形状与校验入口）
// ============================================================

/** AI 单字段输出：值 + 证据（证据必须是原文子串，否则丢弃） */
export interface ImprovAiField<T> {
    value: T;
    evidence?: string;
}

/**
 * AI 意图输出。
 *
 * 与 `ImprovIntentFields` 的差别：值直接是 T，不带来源；来源由解析器
 * 统一标成 `ai`。证据缺失或不是原文子串的字段会被丢弃。
 */
export type ImprovAiIntentFields = {
    [K in keyof ImprovIntentFields]?: ImprovAiField<
        NonNullable<ImprovIntentFields[K]> extends ImprovFieldRecord<infer Value>
            ? Value
            : never
    >;
};

// ============================================================
// 样本（向量检索预留；Phase 1 只定义类型，不做存储）
// ============================================================

export interface IntentSampleV1 {
    schemaVersion: 1;
    /** 原文片段（整句或残差） */
    text: string;
    /** 所属分段作用域；全局样本为 null */
    segmentScope: ImprovSegmentScopeSpec | null;
    /** 识别结果（不含生成器参数） */
    fields: ImprovIntentFields;
    /** 字段 → 证据原文 */
    evidence: Record<string, string>;
    /** 该字段由谁给出 */
    sources: Record<string, 'local' | 'ai'>;
    /** 用户是否直接采用（生成成功且未改） */
    accepted: boolean;
    createdAt: number;
    /** 产生结果的模型标识，便于按版本淘汰 */
    model?: string;
}
