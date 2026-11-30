/**
 * residualEvidence — 在扫描残差里定位 AI 证据原文（纯函数）。
 *
 * 解析器只校验证据是否为字符串；是否真的来自残差由这里统一判断。
 * 先精确匹配，再按空白归一化匹配（保留回原文下标），空白差异不会
 * 把合法证据误杀。
 */

import type {
    ImprovDescriptionScan,
    ImprovTextSpan,
} from '../../types/improv/index.ts';

export interface ResidualEvidenceLocation {
    span: ImprovTextSpan;
    /** 证据所在分段；全局残差为 undefined */
    segmentId?: string;
}

function collapseWhitespace(text: string): string {
    return text.replace(/\s+/g, ' ').trim();
}

/** 只折叠 ASCII 字母，长度不变；全角字符维持原样 */
function asciiLower(text: string): string {
    return text.replace(/[A-Z]/g, char => char.toLowerCase());
}

/** 保留字符到原文下标的映射，供空白归一化后的证据定位 */
function normalizeWithMap(text: string): { normalized: string; positions: number[] } {
    let normalized = '';
    const positions: number[] = [];
    let pendingSpace = false;
    for (let index = 0; index < text.length; index++) {
        const char = text[index];
        if (/\s/.test(char)) {
            if (normalized !== '') pendingSpace = true;
            continue;
        }
        if (pendingSpace) {
            normalized += ' ';
            positions.push(index);
            pendingSpace = false;
        }
        normalized += /[A-Z]/.test(char) ? char.toLowerCase() : char;
        positions.push(index);
    }
    return { normalized, positions };
}

/**
 * 查找 AI 证据在残差中的位置。
 *
 * @returns 精确或空白归一化命中时的 span/segmentId；不在残差内为 undefined。
 */
export function findResidualEvidence(
    scan: ImprovDescriptionScan,
    evidence: string | undefined,
): ResidualEvidenceLocation | undefined {
    if (!evidence) return undefined;
    const trimmed = evidence.trim();
    if (trimmed === '') return undefined;

    for (const part of scan.residual) {
        const index = part.text.indexOf(trimmed);
        if (index >= 0) {
            return {
                span: {
                    start: part.span.start + index,
                    end: part.span.start + index + trimmed.length,
                },
                ...(part.segmentId ? { segmentId: part.segmentId } : {}),
            };
        }
    }

    const needle = asciiLower(collapseWhitespace(trimmed));
    if (needle === '') return undefined;
    for (const part of scan.residual) {
        const { normalized, positions } = normalizeWithMap(part.text);
        const index = normalized.indexOf(needle);
        if (index < 0) continue;
        return {
            span: {
                start: part.span.start + positions[index],
                end: part.span.start + positions[index + needle.length - 1] + 1,
            },
            ...(part.segmentId ? { segmentId: part.segmentId } : {}),
        };
    }
    return undefined;
}
