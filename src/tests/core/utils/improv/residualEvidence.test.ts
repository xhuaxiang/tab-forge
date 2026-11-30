/**
 * residualEvidence — AI 证据在残差里的定位。
 *
 * 除精确匹配外，只放宽空白与 ASCII 大小写；span 必须仍映射回原文下标。
 */

import { describe, it, expect } from 'vitest';
import { findResidualEvidence } from '../../../../core/utils/improv/residualEvidence.ts';
import type { ImprovDescriptionScan } from '../../../../core/types/improv/index.ts';

function scanOf(text: string, segmentId: string | null = null): ImprovDescriptionScan {
    return {
        text,
        fields: {},
        segments: [],
        residual: [{ text, span: { start: 0, end: text.length }, segmentId }],
        consumedSpans: [],
        unsupported: [],
    };
}

describe('findResidualEvidence', () => {
    it('精确命中时返回原文下标', () => {
        expect(findResidualEvidence(scanOf('Groovy Feel 一点'), 'Groovy Feel'))
            .toEqual({ span: { start: 0, end: 11 } });
    });

    it('ASCII 大小写不敏感，span 仍映射回原文', () => {
        expect(findResidualEvidence(scanOf('Groovy Feel 一点'), 'groovy feel'))
            .toEqual({ span: { start: 0, end: 11 } });
        expect(findResidualEvidence(scanOf('groovy feel'), 'Groovy Feel'))
            .toEqual({ span: { start: 0, end: 11 } });
    });

    it('空白差异与大小写同时存在时仍能定位', () => {
        expect(findResidualEvidence(scanOf('  Groovy   Feel  '), 'groovy feel'))
            .toEqual({ span: { start: 2, end: 15 } });
    });

    it('带分段归属的证据原样返回 segmentId', () => {
        expect(findResidualEvidence(scanOf('摇摆一点', 'seg-0'), '摇摆'))
            .toEqual({ span: { start: 0, end: 2 }, segmentId: 'seg-0' });
    });

    it('证据不在残差里时返回 undefined', () => {
        expect(findResidualEvidence(scanOf('氛围慵懒'), '练手感')).toBeUndefined();
    });
});
