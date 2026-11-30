/**
 * residualLimit — 残差分片预算：按分片边界截断，不切开某一片。
 */

import { describe, it, expect } from 'vitest';
import { limitResidualParts } from '../../../../core/utils/improv/residualLimit.ts';

describe('limitResidualParts', () => {
    it('整片放不下就不放，不切半片', () => {
        const limited = limitResidualParts(['甲'.repeat(250), '乙'.repeat(250)], 300);

        expect(limited.text).toBe('甲'.repeat(250));
        expect(limited.truncated).toBe(true);
        expect(limited.text).not.toContain('乙');
    });

    it('第一片本身超限时整片保留，避免残差全空', () => {
        const limited = limitResidualParts(['甲'.repeat(250), '乙'], 100);

        expect(limited.text).toBe('甲'.repeat(250));
        expect(limited.truncated).toBe(true);
    });

    it('未超限时不提示截断', () => {
        const limited = limitResidualParts(['甲', '乙']);

        expect(limited.text).toBe('甲\n乙');
        expect(limited.truncated).toBe(false);
    });
});
