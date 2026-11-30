/**
 * residualLimit — 残差分片的长度预算（纯函数）。
 *
 * AI prompt 与本地摘要共用同一份截断口径：按分片边界截断，不切开某一片，
 * 否则 AI 看到的 evidence 原文与摘要展示的文本会不一致。
 */

import { LOCAL_IMPROV_CONFIG } from '../../config.ts';

export interface LimitedResidual {
    text: string;
    truncated: boolean;
}

/**
 * 按残差分片边界截断。
 *
 * 分片不切开：放不下整片就不放，宁可少给一片也不能让 evidence 与展示
 * 原文对不上。单片本身超限时仍整片保留，避免第一片被吞掉后什么都看不到。
 */
export function limitResidualParts(
    parts: readonly string[],
    limit = LOCAL_IMPROV_CONFIG.description.maxResidualChars,
): LimitedResidual {
    const selected: string[] = [];
    let length = 0;
    let truncated = false;
    for (const part of parts) {
        if (part.trim() === '') continue;
        const nextLength = length + (selected.length > 0 ? 1 : 0) + part.length;
        if (selected.length > 0 && nextLength > limit) {
            truncated = true;
            break;
        }
        selected.push(part);
        length = nextLength;
    }
    return {
        text: selected.join('\n'),
        truncated,
    };
}
