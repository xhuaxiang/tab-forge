/**
 * descriptionScan — scope 解析、字段归属与残差补集测试。
 */

import { describe, it, expect } from 'vitest';
import {
    matchGlobalPractice,
    scanImprovDescription,
} from '../../../../core/utils/improv/descriptionScan.ts';
import type {
    ImprovDescriptionScan,
} from '../../../../core/types/improv/index.ts';

const SEPARATOR_RE = /[\s,，。;；、|:：\-–—~!?！？()（）[\]【】]/;

function expectComplementInvariant(source: string, scan: ImprovDescriptionScan): void {
    expect(scan.text).toBe(source);

    const consumed = new Set<number>();
    for (const span of scan.consumedSpans) {
        for (let index = span.start; index < span.end; index++) consumed.add(index);
    }

    const residual = new Set<number>();
    for (const part of scan.residual) {
        expect(part.text).toBe(source.slice(part.span.start, part.span.end));
        for (let index = part.span.start; index < part.span.end; index++) {
            expect(consumed.has(index)).toBe(false);
            residual.add(index);
        }
    }

    // 已消费 + 残差 + 分隔符 = 原文
    for (let index = 0; index < source.length; index++) {
        if (consumed.has(index) || residual.has(index)) continue;
        expect(SEPARATOR_RE.test(source[index])).toBe(true);
    }
}

describe('scanImprovDescription — scope', () => {
    it('识别常见 scope 写法', () => {
        const cases: Array<[string, unknown]> = [
            ['前4小节摇摆', { kind: 'firstN', count: 4 }],
            ['first 3 bars rock', { kind: 'firstN', count: 3 }],
            ['最后2小节摇滚', { kind: 'lastN', count: 2 }],
            ['last 2 bars rock', { kind: 'lastN', count: 2 }],
            ['第2-4小节摇滚', { kind: 'measureRange', start: 2, end: 4 }],
            ['第3到第5小节摇滚', { kind: 'measureRange', start: 3, end: 5 }],
            ['第3-第5小节摇滚', { kind: 'measureRange', start: 3, end: 5 }],
            ['从第3小节到第5小节摇滚', { kind: 'measureRange', start: 3, end: 5 }],
            ['第3小节摇滚', { kind: 'measure', measure: 3 }],
            ['从第3小节起爵士', { kind: 'fromMeasure', start: 3 }],
            ['第3小节起摇滚', { kind: 'fromMeasure', start: 3 }],
            ['从3小节起爵士', { kind: 'fromMeasure', start: 3 }],
            ['from measure 3 to 5 rock', { kind: 'measureRange', start: 3, end: 5 }],
            ['from bar 3 to bar 5 rock', { kind: 'measureRange', start: 3, end: 5 }],
            ['from 3 to 5 bars rock', { kind: 'measureRange', start: 3, end: 5 }],
            ['后面摇滚', { kind: 'afterPrevious' }],
            ['the rest rock', { kind: 'afterPrevious' }],
        ];

        for (const [text, scope] of cases) {
            const scan = scanImprovDescription(text);
            expect(scan.segments, text).toHaveLength(1);
            expect(scan.segments[0].scope, text).toEqual(scope);
        }
    });

    it('scope 标记不误判成 numMeasures', () => {
        for (const text of ['前4小节摇摆', '第4小节摇摆', '从第4小节起摇摆']) {
            const scan = scanImprovDescription(text);
            expect(scan.fields.numMeasures, text).toBeUndefined();
        }
    });

    it('range 优先于 fromMeasure，连接词/起点词不落残差', () => {
        for (const [source, scope] of [
            ['from measure 3 to 5 rock', { kind: 'measureRange', start: 3, end: 5 }],
            ['第3小节起摇滚', { kind: 'fromMeasure', start: 3 }],
            ['从3小节起爵士', { kind: 'fromMeasure', start: 3 }],
        ] as const) {
            const scan = scanImprovDescription(source);
            expect(scan.segments[0].scope, source).toEqual(scope);
            expect(scan.residual, source).toEqual([]);
        }
    });

    it('记录 0-based 的 scope/region 区间', () => {
        const source = 'D大调 前4小节摇摆一点，高密度';
        const scan = scanImprovDescription(source);

        expect(scan.segments).toHaveLength(1);
        expect(scan.segments[0].scopeSpan).toEqual({ start: 4, end: 8 });
        expect(scan.segments[0].region).toEqual({ start: 8, end: source.length });
        expect(scan.fields.numMeasures).toBeUndefined();
        expect(scan.fields.key?.value).toBe('D');
    });
});

describe('scanImprovDescription — 字段归属', () => {
    it('无分段时可分段字段并入全局 fields', () => {
        const scan = scanImprovDescription('D大调 摇摆 轻一点 高密度');

        expect(scan.segments).toHaveLength(0);
        expect(scan.fields.key?.value).toBe('D');
        expect(scan.fields.scaleType?.value).toBe('Major (Ionian)');
        expect(scan.fields.scaleType?.provenance.source).toBe('derived');
        expect(scan.fields.rhythm?.value.feel).toBe('swing');
        expect(scan.fields.dynamics?.value.level).toBe('soft');
        expect(scan.fields.density?.value).toBe('高');
    });

    it('有分段时可分段字段只进各自 segment.fields', () => {
        const scan = scanImprovDescription('前4小节爵士，第5小节摇滚');

        expect(scan.segments).toHaveLength(2);
        expect(scan.fields.style).toBeUndefined();
        expect(scan.segments[0].fields.style?.value).toBe('Jazz');
        expect(scan.segments[1].fields.style?.value).toBe('Rock');
    });

    it('scope 标记之前的内容作为全局字段', () => {
        const scan = scanImprovDescription('爵士，前4小节摇滚');

        expect(scan.fields.style?.value).toBe('Jazz');
        expect(scan.segments[0].fields.style?.value).toBe('Rock');
    });

    it('中英混排仍按各 region 归属', () => {
        const scan = scanImprovDescription('first 4 bars swing, 第5小节 rock');

        expect(scan.segments).toHaveLength(2);
        expect(scan.fields.numMeasures).toBeUndefined();
        expect(scan.segments[0].fields.rhythm?.value.feel).toBe('swing');
        expect(scan.segments[1].fields.style?.value).toBe('Rock');
    });

    it('分段内的小节写法被消费，不生成 progression，也不提升为全局', () => {
        const source = '前4小节 | C G | 后面 | D A |';
        const scan = scanImprovDescription(source);

        expect(scan.fields).toEqual({});
        expect(scan.fields.progression).toBeUndefined();
        expect(scan.segments[0].fields.progression).toBeUndefined();
        expect(scan.segments[1].fields.progression).toBeUndefined();
        expect(scan.unsupported.map(item => item.code))
            .toContain('pieceLevelInSegment');
        // 和弦字母全部落在已消费区间，残差里不能残留可被再次解析的和弦名
        expect(scan.residual.filter(part => /[A-G]/.test(part.text))).toEqual([]);
        expectComplementInvariant(source, scan);
    });

    it('分段内的拍号只进该段，不套到全曲', () => {
        const scan = scanImprovDescription('前4小节 摇滚 后面 3/4 拍');

        expect(scan.fields).toEqual({});
        expect(scan.segments[0].fields.style?.value).toBe('Rock');
        expect(scan.segments[1].fields.timeSignature?.value).toBe('3/4');
        expect(scan.unsupported.map(item => item.code))
            .toContain('pieceLevelInSegment');
    });

    it('分段内的调性只进各段，不合并成全局 key', () => {
        const scan = scanImprovDescription('前4小节 D大调 后面 C大调');

        expect(scan.fields).toEqual({});
        expect(scan.segments[0].fields.key?.value).toBe('D');
        expect(scan.segments[1].fields.key?.value).toBe('C');
        expect(scan.unsupported.map(item => item.code))
            .toContain('pieceLevelInSegment');
    });

    it('分段内的小节总数同样触发 pieceLevelInSegment', () => {
        const scan = scanImprovDescription('前4小节 摇滚 后面 再练8小节');

        expect(scan.fields.numMeasures).toBeUndefined();
        expect(scan.unsupported.map(item => item.code))
            .toContain('pieceLevelInSegment');
    });

    it('超过 maxSegments 的分段整段消费，不泄漏成全局', () => {
        const heads = Array.from({ length: 8 }, (_, index) => `第${index + 1}小节 摇滚`);
        const source = `${heads.join(' ')} 第9小节 转调 D大调 | E A |`;
        const scan = scanImprovDescription(source);

        expect(scan.segments).toHaveLength(8);
        expect(scan.fields.key).toBeUndefined();
        expect(scan.fields.progression).toBeUndefined();
        expect(scan.fields.scaleType).toBeUndefined();
        expect(scan.unsupported.map(item => item.code)).toContain('segmentLimit');
        // 溢出正文既不能落进全局残差，也不能留下可再次解析的和弦名
        expect(scan.residual.filter(part => /D大调|[A-G]/.test(part.text))).toEqual([]);
        expectComplementInvariant(source, scan);
    });
});

describe('scanImprovDescription — reset', () => {
    it('后面自由 / 其余随意识别为 reset', () => {
        const scan = scanImprovDescription('前4小节摇摆，后面自由');

        expect(scan.segments).toHaveLength(2);
        expect(scan.segments[0].reset).toBe(false);
        expect(scan.segments[0].fields.rhythm?.value.feel).toBe('swing');
        expect(scan.segments[1].reset).toBe(true);
        expect(scan.segments[1].fields).toEqual({});
    });

    it('不误伤「自由音」与「自由一点」', () => {
        const freeNote = scanImprovDescription('第2小节自由音');
        expect(freeNote.segments[0].reset).toBe(false);

        const freePolicy = scanImprovDescription('第2小节自由一点');
        expect(freePolicy.segments[0].reset).toBe(false);
        expect(freePolicy.segments[0].fields.nonChordTones?.value.policy).toBe('free');
    });
});

describe('scanImprovDescription — 残差', () => {
    it('残差是已消费区间的补集，trim 后按 region 归属', () => {
        const source = 'D大调 前4小节摇摆一点，高密度';
        const scan = scanImprovDescription(source);

        expect(scan.residual).toHaveLength(1);
        expect(scan.residual[0].text).toBe('一点');
        expect(scan.residual[0].segmentId).toBe('seg-0');
        expectComplementInvariant(source, scan);
    });

    it('补集不变量在无分段与中英混排下都成立', () => {
        for (const source of [
            '爵士 16 小节 高密度 7/8 D大调',
            'first 4 bars swing, 第5小节 rock',
            '和弦进行：C G Am F、D 大调、7-10品',
        ]) {
            expectComplementInvariant(source, scanImprovDescription(source));
        }
    });

    it('纯分隔符不产生残差', () => {
        const scan = scanImprovDescription('摇摆，八分');
        expect(scan.residual.every(part => part.text.trim() !== '')).toBe(true);
    });
});

describe('scanImprovDescription — unsupported', () => {
    it('复用本地不支持项并补三连音 / 速度变化', () => {
        const scan = scanImprovDescription('三连音，渐慢，在 E 型（CAGED）内');
        const codes = scan.unsupported.map(item => item.code);

        expect(codes).toContain('triplets');
        expect(codes).toContain('tempo');
        expect(codes).toContain('caged');
    });
});

describe('scanImprovDescription — 乐句长度与 numMeasures', () => {
    it('「每4小节一句」不被当成总小节数，且「每」被消费', () => {
        const scan = scanImprovDescription('每4小节一句 摇摆');

        expect(scan.fields.numMeasures).toBeUndefined();
        expect(scan.fields.phrase?.value.lengthMeasures).toBe(4);
        expect(scan.fields.rhythm?.value.feel).toBe('swing');
        expect(scan.residual).toEqual([]);
    });

    it('英文短语长度同样优先于 numMeasures', () => {
        const scan = scanImprovDescription('4 bars per phrase swing');

        expect(scan.fields.numMeasures).toBeUndefined();
        expect(scan.fields.phrase?.value.lengthMeasures).toBe(4);
        expect(scan.fields.rhythm?.value.feel).toBe('swing');
    });

    it('「4小节为一句」完整消费，不污染 numMeasures', () => {
        const scan = scanImprovDescription('4小节为一句');

        expect(scan.fields.numMeasures).toBeUndefined();
        expect(scan.fields.phrase?.value.lengthMeasures).toBe(4);
        expect(scan.residual).toEqual([]);
    });

    it('非法乐句长度 3 只丢弃字段并记 unsupported，不回退成 numMeasures', () => {
        const scan = scanImprovDescription('每3小节一句');

        expect(scan.fields.numMeasures).toBeUndefined();
        expect(scan.fields.phrase).toBeUndefined();
        expect(scan.unsupported.map(item => item.code))
            .toContain('invalidPhraseLength');
        expect(scan.residual).toEqual([]);
    });

    it('英文非法乐句长度同样不回退成 numMeasures', () => {
        const scan = scanImprovDescription('3 bars per phrase');

        expect(scan.fields.numMeasures).toBeUndefined();
        expect(scan.fields.phrase).toBeUndefined();
        expect(scan.unsupported.map(item => item.code))
            .toContain('invalidPhraseLength');
        expect(scan.residual).toEqual([]);
    });

    it('重复乐句长度全部消费，后一个数字不变成总小节数', () => {
        const scan = scanImprovDescription('每4小节一句 2小节一句');

        expect(scan.fields.numMeasures).toBeUndefined();
        expect(scan.fields.phrase?.value.lengthMeasures).toBe(4);
        expect(scan.residual).toEqual([]);
    });

    it('「phrases every N bars」正反两种英文语序都完整消费', () => {
        const valid = scanImprovDescription('phrases every 4 bars');
        expect(valid.fields.numMeasures).toBeUndefined();
        expect(valid.fields.phrase?.value.lengthMeasures).toBe(4);
        expect(valid.residual).toEqual([]);

        const invalid = scanImprovDescription('phrases every 3 bars');
        expect(invalid.fields.numMeasures).toBeUndefined();
        expect(invalid.fields.phrase).toBeUndefined();
        expect(invalid.unsupported.map(item => item.code))
            .toContain('invalidPhraseLength');
        expect(invalid.residual).toEqual([]);
    });

    it('斜杠并列的乐句长度整体消费，不取单值也不污染 numMeasures', () => {
        for (const source of [
            'phrases every 4/3 bars',
            '4/3 bars per phrase',
            '每4/3小节一句',
        ]) {
            const scan = scanImprovDescription(source);
            expect(scan.fields.numMeasures, source).toBeUndefined();
            expect(scan.fields.phrase?.value.lengthMeasures, source).toBeUndefined();
            expect(scan.residual, source).toEqual([]);
            expect(scan.unsupported.map(item => item.code), source)
                .toContain('invalidPhraseLength');
        }

        const legal = scanImprovDescription('phrases every 4 bars');
        expect(legal.fields.phrase?.value.lengthMeasures).toBe(4);
    });
});

describe('scanImprovDescription — 分段内指法', () => {
    it('已有全局 key 时分段内指法不覆盖也不提升', () => {
        const scan = scanImprovDescription('D大调 第2小节 C的Mi型');

        expect(scan.fields.key?.value).toBe('D');
        expect(scan.fields.key?.provenance.source).toBe('local');
        expect(scan.segments[0].fields.fingering?.value).toBe('Mi');
    });

    it('全局没有 key 且指法为唯一来源时兜底派生（例外语义）', () => {
        const scan = scanImprovDescription('第2小节 C的Mi型');

        expect(scan.fields.key?.value).toBe('C');
        expect(scan.fields.key?.provenance.source).toBe('derived');
        expect(scan.fields.key?.provenance.derivedFrom).toEqual(['fingering']);
        expect(scan.segments[0].fields.fingering?.value).toBe('Mi');
    });
});

describe('scanImprovDescription — 多行/宽空白小节写法', () => {
    it('全局小节写法被消费但不生成字段，多行散文保留在残差里', () => {
        const source = '| C G |\n这里先停一下\n| Am F |';
        const scan = scanImprovDescription(source);

        expect(scan.fields.progression).toBeUndefined();
        expect(scan.segments).toHaveLength(0);
        expect(scan.residual.map(part => part.text)).toContain('这里先停一下');
        expect(scan.residual.filter(part => /[A-G]/.test(part.text))).toEqual([]);
        expectComplementInvariant(source, scan);
    });

    it('宽前导空白不越过末尾、不吞掉尾部散文', () => {
        const source = '|          C G | Am F| 收尾';
        const scan = scanImprovDescription(source);

        expect(scan.fields.progression).toBeUndefined();
        expect(scan.residual.map(part => part.text)).toContain('收尾');
        for (const span of scan.consumedSpans) {
            expect(span.end).toBeLessThanOrEqual(source.indexOf('收尾'));
        }
        expectComplementInvariant(source, scan);
    });
});

describe('scanImprovDescription — 多子键与否定词', () => {
    it('同一组多个子键各自消费，不吞掉中间残差', () => {
        const scan = scanImprovDescription('摇摆一点切分');

        expect(scan.fields.rhythm?.value).toEqual({
            feel: 'swing',
            syncopation: 'medium',
        });
        expect(scan.residual).toEqual([
            { text: '一点', span: { start: 2, end: 4 }, segmentId: null },
        ]);
        expect(scan.consumedSpans).toEqual([
            { start: 0, end: 2 },
            { start: 4, end: 6 },
        ]);
    });

    it('「长音收尾」不误判为低密度', () => {
        const scan = scanImprovDescription('长音收尾');

        expect(scan.fields.density).toBeUndefined();
        expect(scan.fields.phrase?.value.ending).toBe('long');
    });

    it('「不要解决」判为开放结尾，不判解决', () => {
        const scan = scanImprovDescription('不要解决');

        expect(scan.fields.phrase?.value.ending).toBe('open');
    });

    it('「不要大量切分」不判重度切分', () => {
        const scan = scanImprovDescription('不要大量切分');

        expect(scan.fields.rhythm?.value.syncopation).toBe('none');
    });
});

describe('matchGlobalPractice', () => {
    it('全局练习意图生效并从残差中消费', () => {
        const scan = scanImprovDescription('练推弦');

        expect(matchGlobalPractice(scan)?.value).toBe('technique');
        expect(scan.residual.some(part => part.text.includes('练推弦'))).toBe(false);
    });

    it('分段内练习意图既不生效也会保留在分段残差', () => {
        const scan = scanImprovDescription('前4小节 练推弦');

        expect(matchGlobalPractice(scan)).toBeUndefined();
        expect(scan.residual.some(part => part.segmentId !== null
            && part.text.includes('练推弦'))).toBe(true);
    });

    it('分段里的练习意图不提升为整曲', () => {
        const scan = scanImprovDescription('前4小节 爵士 后面 练耳');

        expect(matchGlobalPractice(scan)).toBeUndefined();
        expect(scan.residual.some(part => part.segmentId !== null
            && part.text.includes('练耳'))).toBe(true);
    });

    it('scope 标记之前的练习意图仍然生效', () => {
        const scan = scanImprovDescription('练耳 前4小节 爵士');

        expect(matchGlobalPractice(scan)?.value).toBe('ear');
    });
});

describe('scanImprovDescription — tempo 边界', () => {
    it('渐慢/渐快报 tempo，渐强/渐弱不报', () => {
        const slow = scanImprovDescription('渐慢');
        expect(slow.unsupported.map(item => item.code)).toContain('tempo');
        expect(slow.unsupported.find(item => item.code === 'tempo')?.key)
            .toBe('improv.unsupported.tempo');

        const louder = scanImprovDescription('渐强');
        expect(louder.unsupported.map(item => item.code)).not.toContain('tempo');
    });
});
