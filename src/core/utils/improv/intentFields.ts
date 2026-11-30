/**
 * 意图字段内部工具：字段键白名单与统一写入入口。
 *
 * 扫描（descriptionScan）与合并（resolveIntent）必须共用同一份白名单；
 * 否则新增字段时会出现「扫描能识别、合并静默漏掉」或 dropped 漏报。
 */

import type {
    ImprovBriefFieldKey,
    ImprovIntentFields,
    ImprovIntentGroupKey,
} from '../../types/improv/index.ts';

export type IntentFieldKey = keyof ImprovIntentFields;

/** 生成器 v1 可直接消费的标量字段；新增 brief 字段时由 satisfies 提醒 */
export const INTENT_SCALAR_FIELD_KEYS = [
    'numMeasures',
    'key',
    'scaleType',
    'style',
    'density',
    'timeSignature',
    'fingering',
    'fretRange',
    'progression',
    'chordsPerMeasure',
] as const satisfies readonly ImprovBriefFieldKey[];

/**
 * 可在单个分段内生效的字段。分段的调性/拍号/和弦进行等 piece-level
 * 字段当前只保留在段内供展示，不进入全局生成选项。
 */
export const SEGMENTABLE_FIELD_KEYS = [
    'style',
    'density',
    'fingering',
    'fretRange',
    'rhythm',
    'dynamics',
    'nonChordTones',
    'phrase',
] as const satisfies readonly IntentFieldKey[];

const SEGMENTABLE_FIELD_KEY_SET = new Set<string>(SEGMENTABLE_FIELD_KEYS);

export function isSegmentableFieldKey(key: IntentFieldKey): boolean {
    return SEGMENTABLE_FIELD_KEY_SET.has(key);
}

type GroupIntentValue<K extends ImprovIntentGroupKey> =
    NonNullable<ImprovIntentFields[K]>['value'];
type GroupIntentSubkey<K extends ImprovIntentGroupKey> =
    keyof GroupIntentValue<K> & string;

/** 四组意图的子键白名单（合并与 dropped 展开共用） */
export const INTENT_GROUP_SUBKEYS = {
    rhythm: ['feel', 'subdivision', 'syncopation'],
    dynamics: ['level', 'contrast', 'accents'],
    nonChordTones: ['policy'],
    phrase: ['lengthMeasures', 'contour', 'questionAnswer', 'ending'],
} as const satisfies {
    [K in ImprovIntentGroupKey]: readonly GroupIntentSubkey<K>[];
};

type AssertNever<T extends never> = T;

/** 编译期兜底：brief 新增标量字段必须加入白名单，否则此类型报错 */
export type IntentScalarKeysComplete = AssertNever<
    Exclude<ImprovBriefFieldKey, (typeof INTENT_SCALAR_FIELD_KEYS)[number]>
>;

/** 编译期兜底：意图组新增子键必须加入白名单，否则此类型报错 */
export type IntentSubkeysComplete = AssertNever<{
    [K in ImprovIntentGroupKey]: Exclude<
        GroupIntentSubkey<K>,
        (typeof INTENT_GROUP_SUBKEYS)[K][number]
    >;
}[ImprovIntentGroupKey]>;

/** 与字段索引同名的类型断言，避免调用处各自强转 */
export function setIntentField(
    fields: ImprovIntentFields,
    key: IntentFieldKey,
    value: unknown,
): void {
    (fields as Record<IntentFieldKey, unknown>)[key] = value;
}
