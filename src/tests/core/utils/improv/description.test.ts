/**
 * description — 自由描述关键词 matcher 与扫描后的 v1 字段测试。
 */

import { describe, it, expect } from 'vitest';
import {
    detectUnsupportedDescription,
    maskSpans,
    matchDescriptionChordChart,
    matchDescriptionNumMeasures,
    matchDescriptionPractice,
    matchDescriptionProgression,
    matchDescriptionStyle,
    parseDescriptionChordChart,
    parseDescriptionFretRange,
} from '../../../../core/utils/improv/description.ts';
import { scanImprovDescription } from '../../../../core/utils/improv/descriptionScan.ts';

/** 只取 v1 生成选项字段，忽略 `scan` 额外识别的意图组 */
const V1_KEYS = [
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
] as const;

function parsedV1(text: string): Record<string, unknown> {
    const scan = scanImprovDescription(text);
    const result: Record<string, unknown> = {};
    for (const key of V1_KEYS) {
        const record = scan.fields[key];
        if (record) result[key] = record.value;
    }
    return result;
}

describe('scanImprovDescription — v1 字段', () => {
    it('空描述不产生任何覆盖', () => {
        expect(parsedV1('')).toEqual({});
        expect(parsedV1('   \n  ')).toEqual({});
    });

    it('识别风格关键词，并取文本中最先出现的那个', () => {
        expect(parsedV1('来一段爵士')).toEqual({ style: 'Jazz' });
        expect(parsedV1('蓝调一点')).toEqual({ style: 'Blues' });
        expect(parsedV1('先爵士再摇滚')).toEqual({ style: 'Jazz' });
        expect(parsedV1('摇滚然后爵士')).toEqual({ style: 'Rock' });
        expect(parsedV1('classical guitar')).toEqual({ style: 'Classical' });
    });

    it('识别密度关键词', () => {
        expect(parsedV1('高密度')).toEqual({ density: '高' });
        expect(parsedV1('音符少一点，稀疏些')).toEqual({ density: '低' });
        expect(parsedV1('中等密度')).toEqual({ density: '中' });
        expect(parsedV1('high density')).toEqual({ density: '高' });
        expect(parsedV1('sparse')).toEqual({ density: '低' });
    });

    it('识别小节数与拍号，并夹到本地配置范围内', () => {
        expect(parsedV1('16 小节')).toEqual({ numMeasures: 16 });
        expect(parsedV1('8小节 7/8')).toEqual({
            numMeasures: 8,
            timeSignature: '7/8',
        });
        expect(parsedV1('12 bars in 6/8')).toEqual({
            numMeasures: 12,
            timeSignature: '6/8',
        });
        expect(parsedV1('99 小节')).toEqual({ numMeasures: 16 });
        expect(parsedV1('1 小节')).toEqual({ numMeasures: 2 });
    });

    it('不认识的拍号不覆盖', () => {
        expect(parsedV1('8/8')).toEqual({});
        expect(parsedV1('4/4')).toEqual({ timeSignature: '4/4' });
    });

    it('大小调调性同时推导默认音阶', () => {
        expect(parsedV1('D 大调')).toEqual({
            key: 'D',
            scaleType: 'Major (Ionian)',
        });
        expect(parsedV1('a小调')).toEqual({
            key: 'Am',
            scaleType: 'Natural Minor (Aeolian)',
        });
        expect(parsedV1('F# minor')).toEqual({
            key: 'F#m',
            scaleType: 'Natural Minor (Aeolian)',
        });
        expect(parsedV1('Bb大调')).toEqual({
            key: 'Bb',
            scaleType: 'Major (Ionian)',
        });
        expect(parsedV1('Am')).toEqual({
            key: 'Am',
            scaleType: 'Natural Minor (Aeolian)',
        });
    });

    it('显式音阶覆盖调性推导出的默认音阶', () => {
        expect(parsedV1('A 小调 布鲁斯音阶')).toEqual({
            key: 'Am',
            scaleType: 'Blues',
            style: 'Blues',
        });
        expect(parsedV1('D major, blues scale')).toEqual({
            key: 'D',
            scaleType: 'Blues',
            style: 'Blues',
        });
    });

    it('识别常见音阶关键词', () => {
        expect(parsedV1('小调五声')).toEqual({
            scaleType: 'Pentatonic Minor',
        });
        expect(parsedV1('自然小调')).toEqual({
            scaleType: 'Natural Minor (Aeolian)',
        });
        expect(parsedV1('和声小调')).toEqual({
            scaleType: 'Harmonic Minor',
        });
        expect(parsedV1('dorian')).toEqual({
            scaleType: 'Dorian',
        });
    });

    it('组合描述一次覆盖多个字段', () => {
        expect(parsedV1('爵士 16 小节 高密度 7/8 D大调')).toEqual({
            style: 'Jazz',
            numMeasures: 16,
            density: '高',
            timeSignature: '7/8',
            key: 'D',
            scaleType: 'Major (Ionian)',
        });
    });

    it('纯英文组合也能解析', () => {
        expect(parsedV1('jazz 12 bars, high density, 6/8, in D major')).toEqual({
            style: 'Jazz',
            numMeasures: 12,
            density: '高',
            timeSignature: '6/8',
            key: 'D',
            scaleType: 'Major (Ionian)',
        });
    });

    it('无关文字不会误命中', () => {
        expect(parsedV1('随便弹点好听的')).toEqual({});
        expect(parsedV1('AI 即兴')).toEqual({});
        expect(parsedV1('I am ready')).toEqual({});
    });

    it('识别把位范围', () => {
        expect(parsedV1('7-10品')).toEqual({
            fretRange: { min: 7, max: 10 },
        });
        expect(parsedV1('把位固定在 8 到 13 品')).toEqual({
            fretRange: { min: 8, max: 13 },
        });
        expect(parsedV1('在 8–13 品内即兴')).toEqual({
            fretRange: { min: 8, max: 13 },
        });
    });

    it('小节写法只消费区间，不折平 progression；也不把 Am 误当调性', () => {
        expect(parsedV1('在 | C G | Am F | 内即兴')).toEqual({});
        expect(parseDescriptionChordChart('在 | C G | Am F | 内即兴')).toEqual([
            [
                { rootPitchClass: 0, quality: 'major' },
                { rootPitchClass: 7, quality: 'major' },
            ],
            [
                { rootPitchClass: 9, quality: 'minor' },
                { rootPitchClass: 5, quality: 'major' },
            ],
        ]);
    });

    it('识别带标签的进行，且不把进行内容当成调性', () => {
        expect(parsedV1('和弦进行：C G Am F')).toEqual({
            progression: [
                { rootPitchClass: 0, quality: 'major' },
                { rootPitchClass: 7, quality: 'major' },
                { rootPitchClass: 9, quality: 'minor' },
                { rootPitchClass: 5, quality: 'major' },
            ],
        });
    });

    it('多行标签进行全部掩码，第二行的和弦名不会让进调性', () => {
        expect(parsedV1('和弦进行：C G Am F\n和弦进行：D A Bm G').key).toBeUndefined();
    });

    it('非法小节写法也整段掩码，不从区间里推调性', () => {
        expect(parsedV1('| C Am | H |').key).toBeUndefined();
    });

    it('五型指法已支持，只有 CAGED 命名与自然音限制进入不支持提示', () => {
        expect(detectUnsupportedDescription('把位固定在 7-10 品')).toEqual([]);
        expect(detectUnsupportedDescription('在 La 指型内')).toEqual([]);
        expect(detectUnsupportedDescription('在 E 型（CAGED）内')).toEqual([
            'C/A/G/E/D 型（CAGED）命名不由本地映射，交给 AI 需求解析（本地支持 Mi/Sol/La/Si/Re）',
        ]);
        for (const shape of ['C 型', 'A 型', 'G 型']) {
            expect(detectUnsupportedDescription(`在 ${shape} 内`)).toHaveLength(1);
        }
        // 五型里的 Re / La 不能被误判成 CAGED
        expect(detectUnsupportedDescription('在 Re 型内')).toEqual([]);
        expect(detectUnsupportedDescription('在 La 型内')).toEqual([]);
        expect(detectUnsupportedDescription('不要 A#，尽量落在 A-G 这些音上')).toContain(
            '自然音/升降音限制暂未支持，生成仍按音阶与和弦音池',
        );
    });

    it('解析标准五型，练习意图由 matchDescriptionPractice 单独提供', () => {
        expect(parsedV1('主要在 C 的 la 指型上做即兴')).toEqual({
            key: 'C',
            scaleType: 'Major (Ionian)',
            fingering: 'La',
        });
        expect(parsedV1('A 小调 Mi 指型，熟悉指板寻找音感')).toEqual({
            key: 'Am',
            scaleType: 'Natural Minor (Aeolian)',
            fingering: 'Mi',
        });
        expect(matchDescriptionPractice('A 小调 Mi 指型，熟悉指板寻找音感')?.value)
            .toBe('fretboard');
        expect(matchDescriptionPractice('练推弦和揉弦')?.value).toBe('technique');
        expect(matchDescriptionPractice('先热身四小节')?.value).toBe('warmup');
    });

    it('指型前缀调性可省略，`型` 与 `指型` 写法都认', () => {
        expect(parsedV1('用 La 指型随便弹')).toEqual({ fingering: 'La' });
        expect(parsedV1('La型即兴')).toEqual({ fingering: 'La' });
        expect(parsedV1('A小调 Mi型')).toEqual({
            key: 'Am',
            scaleType: 'Natural Minor (Aeolian)',
            fingering: 'Mi',
        });
        expect(parsedV1('Am La指型')).toEqual({
            key: 'Am',
            scaleType: 'Natural Minor (Aeolian)',
            fingering: 'La',
        });
    });

    it('不支持提示不会误伤自然音阶与和弦范围写法', () => {
        expect(detectUnsupportedDescription('用自然音阶')).toEqual([]);
        expect(detectUnsupportedDescription('和弦落在 C-G-Am-F 上')).toEqual([]);
    });

    it('标签进行只消费和弦 token，行尾的调性与把位仍然生效', () => {
        expect(parsedV1('和弦进行：C G Am F、D 大调、7-10品')).toEqual({
            progression: [
                { rootPitchClass: 0, quality: 'major' },
                { rootPitchClass: 7, quality: 'major' },
                { rootPitchClass: 9, quality: 'minor' },
                { rootPitchClass: 5, quality: 'major' },
            ],
            key: 'D',
            scaleType: 'Major (Ionian)',
            fretRange: { min: 7, max: 10 },
        });
        expect(parsedV1('和弦进行：2-5-1，7-10品')).toEqual({
            progression: [2, 5, 1],
            fretRange: { min: 7, max: 10 },
        });
    });

    it('标签可以省略冒号', () => {
        expect(parsedV1('和弦进行 C G Am F')).toEqual({
            progression: [
                { rootPitchClass: 0, quality: 'major' },
                { rootPitchClass: 7, quality: 'major' },
                { rootPitchClass: 9, quality: 'minor' },
                { rootPitchClass: 5, quality: 'major' },
            ],
        });
    });

    it('无标点时也不会把行尾把位/调性吞进进行', () => {
        const cGAmF = [
            { rootPitchClass: 0, quality: 'major' },
            { rootPitchClass: 7, quality: 'major' },
            { rootPitchClass: 9, quality: 'minor' },
            { rootPitchClass: 5, quality: 'major' },
        ];
        expect(parsedV1('和弦进行：C G Am F 7-10品')).toEqual({
            progression: cGAmF,
            fretRange: { min: 7, max: 10 },
        });
        expect(parsedV1('和弦进行：C G Am F D 大调')).toEqual({
            progression: cGAmF,
            key: 'D',
            scaleType: 'Major (Ionian)',
        });
    });

    it('七和弦后缀不会被当成调性短语截断', () => {
        expect(parsedV1('和弦进行：Cmaj7 G7')).toEqual({
            progression: [
                { rootPitchClass: 0, quality: 'major7' },
                { rootPitchClass: 7, quality: 'dominant7' },
            ],
        });
    });
});

describe('parseDescriptionChordChart', () => {
    it('从散文里截取含小节线的一行', () => {
        expect(parseDescriptionChordChart('先来 | C G | Am F | 收尾')).toEqual([
            [
                { rootPitchClass: 0, quality: 'major' },
                { rootPitchClass: 7, quality: 'major' },
            ],
            [
                { rootPitchClass: 9, quality: 'minor' },
                { rootPitchClass: 5, quality: 'major' },
            ],
        ]);
    });

    it('支持跨行、单边小节线与行内夹散文的小节写法', () => {
        const expected = [
            [
                { rootPitchClass: 0, quality: 'major' },
                { rootPitchClass: 7, quality: 'major' },
            ],
            [
                { rootPitchClass: 9, quality: 'minor' },
                { rootPitchClass: 5, quality: 'major' },
            ],
        ];
        expect(parseDescriptionChordChart('| C G |\n| Am F |')).toEqual(expected);
        expect(parseDescriptionChordChart('| C G | 然后 | Am F |')).toEqual(expected);
        expect(parseDescriptionChordChart('| C G | then | Am F |')).toEqual(expected);
        expect(parseDescriptionChordChart('C G | Am F')).toEqual(expected);
        expect(parseDescriptionChordChart('| C G | Am F')).toEqual(expected);
        expect(parseDescriptionChordChart('| C G |\nAm F |')).toEqual(expected);
    });

    it('没有小节线或小节内容非法时返回 null', () => {
        expect(parseDescriptionChordChart('C G Am F')).toBeNull();
        expect(parseDescriptionChordChart('| C | H |')).toBeNull();
        expect(parseDescriptionChordChart('| C | H')).toBeNull();
    });
});

describe('parseDescriptionFretRange', () => {
    it('支持连字符、en dash、中文「到/至」', () => {
        expect(parseDescriptionFretRange('7-10品')).toEqual({ min: 7, max: 10 });
        expect(parseDescriptionFretRange('8–13 品')).toEqual({ min: 8, max: 13 });
        expect(parseDescriptionFretRange('10 至 7 品')).toEqual({ min: 7, max: 10 });
        expect(parseDescriptionFretRange('没有范围限制')).toBeNull();
    });

    it('单个品位数字不构成锁定范围', () => {
        expect(parseDescriptionFretRange('4 弦 10 品')).toBeNull();
    });
});

describe('description spans', () => {
    it('匹配器返回 0-based 半开区间', () => {
        expect(matchDescriptionStyle('来一段爵士')).toEqual({
            value: 'Jazz',
            span: { start: 3, end: 5 },
        });
        expect(matchDescriptionNumMeasures('8小节 7/8')).toEqual({
            value: 8,
            span: { start: 0, end: 3 },
        });
        expect(matchDescriptionProgression('和弦进行：C G Am F')).toEqual({
            value: [
                { rootPitchClass: 0, quality: 'major' },
                { rootPitchClass: 7, quality: 'major' },
                { rootPitchClass: 9, quality: 'minor' },
                { rootPitchClass: 5, quality: 'major' },
            ],
            span: { start: 0, end: 13 },
        });
    });

    it('小节写法的 span 只覆盖和弦 token，不含前后散文', () => {
        const text = '先来 | C G | 收尾';
        expect(matchDescriptionChordChart(text)?.span).toEqual({ start: 5, end: 8 });
        expect(matchDescriptionChordChart(text)?.spans).toEqual([{ start: 5, end: 8 }]);
        expect(matchDescriptionProgression(text)?.span).toEqual({ start: 5, end: 8 });
    });

    it('宽前导空白不会让 end 越过末尾', () => {
        const text = '|          C G | Am F| 收尾';
        const match = matchDescriptionProgression(text);

        expect(match?.value).toHaveLength(4);
        expect(match?.span.end).toBeLessThanOrEqual(text.indexOf('收尾'));
        expect(match?.spans?.map(span => text.slice(span.start, span.end)))
            .toEqual(['C G', 'Am F']);
    });

    it('多行写法返回每行精确 span，不吞行间散文', () => {
        const text = '| C G |\n这里先停一下\n| Am F |';
        const match = matchDescriptionChordChart(text);

        expect(match?.spans?.map(span => text.slice(span.start, span.end)))
            .toEqual(['C G', 'Am F']);
    });

    it('maskSpans 保持长度并把已消费字符替换为空格', () => {
        expect(maskSpans('abcdef', [{ start: 1, end: 3 }])).toBe('a  def');
        expect(maskSpans('abcdef', [{ start: 1, end: 3 }, { start: 2, end: 5 }])).toBe('a    f');
        expect(maskSpans('来一段爵士', [{ start: 3, end: 5 }])).toBe('来一段  ');
        expect(maskSpans('abc', [])).toBe('abc');
    });
});

describe('scanImprovDescription 英文词边界（有意的误命中修正）', () => {
    it('单词内部命中不视为关键词', () => {
        expect(parsedV1('rocky')).toEqual({});
        expect(parsedV1('bluesy')).toEqual({});
        expect(parsedV1('jazzier')).toEqual({});
        expect(parsedV1('classicalish')).toEqual({});
    });

    it('独立单词仍正常命中', () => {
        expect(parsedV1('play rock')).toEqual({ style: 'Rock' });
        expect(parsedV1('dorian mode')).toEqual({ scaleType: 'Dorian' });
    });
});

describe('scanImprovDescription 搭配排除', () => {
    it('「长音收尾」不判为低密度', () => {
        expect(parsedV1('长音收尾')).toEqual({});
        expect(parsedV1('长音')).toEqual({ density: '低' });
    });
});
