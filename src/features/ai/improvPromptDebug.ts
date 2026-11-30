/**
 * improvPromptDebug — 两段式 AI 即兴的提示词调试面板。
 *
 * 意图解析：直接编辑 system prompt + 查看按当前面板构造的 user prompt，
 * 测试后展示原始 JSON 与解析结果，不写谱。
 * 表现扩展：先用当前选项生成本地底稿，展示紧凑拍位表；测试后展示
 * 应用/丢弃统计，可由调用方注入的回调决定是否写谱。
 *
 * 本文件不 import `app/dom.ts`；状态与写谱都通过回调由 app 层传入。
 */

import type { Note, TabScore } from '../../core/types/index.ts';
import type {
    HarmonyMeasure,
    ImprovBriefOptions,
    PhrasePlan,
    ResolvedImprovOptions,
} from '../../core/types/improv/index.ts';
import { IMPROV_AI_CONFIG, LOCAL_IMPROV_CONFIG } from '../../core/config.ts';
import { t } from '../../core/i18n/index.ts';
import {
    applyPerformancePatches,
    resolveImprovPlan,
    scanImprovDescription,
} from '../../core/utils/improv/index.ts';
import { callDeepSeek, getApiKey } from './aiService.ts';
import { parseImprovIntentResponse } from './improvIntentParser.ts';
import { parseImprovPatchesResponse } from './improvPatchParser.ts';
import { getEffectiveIntentPrompt, getEffectivePatchPrompt } from './improvPromptEditor.ts';
import {
    buildIntentUserPrompt,
    buildPatchUserPrompt,
    collectResidualText,
} from './improvService.ts';
import { runImprovPipeline } from './improvPipeline.ts';

export interface ImprovPromptDebugOptions {
    apiKey: string;
    extraPrompt: string;
    base: ImprovBriefOptions;
    score: TabScore;
    /** 注入后显示「写入谱面」按钮；由 app 层实现 store 写入 */
    onWriteScore?: (notes: Note[], options: ResolvedImprovOptions) => void;
    onStatus?: (message: string, kind?: 'info' | 'success' | 'error') => void;
}

/** 读取 API Key（调试面板允许用已保存的 Key，不强制面板有值） */
async function readApiKey(fallback: string): Promise<string> {
    return fallback || (await getApiKey()) || '';
}

export function openImprovPromptDebug(options: ImprovPromptDebugOptions): void {
    void (async () => {
        const [intentSystem, patchSystem, apiKey] = await Promise.all([
            getEffectiveIntentPrompt(),
            getEffectivePatchPrompt(),
            readApiKey(options.apiKey),
        ]);
        buildModal(intentSystem, patchSystem, apiKey, options);
    })();
}

function buildModal(
    intentSystem: string,
    patchSystem: string,
    apiKey: string,
    options: ImprovPromptDebugOptions,
): void {
    const modal = document.createElement('div');
    modal.className = 'modal-overlay';
    modal.innerHTML = `
        <div class="modal-content" style="max-width:820px; max-height:88vh; overflow:auto;">
            <h3>${t('ai.debug.improvTitle')}</h3>
            <p class="modal-hint">${t('ai.debug.improvHint')}</p>

            <strong style="font-size:12px;">${t('ai.debug.intentSection')}</strong>
            <textarea class="modal-textarea" id="debugIntentSystem" style="min-height:180px;"></textarea>
            <textarea class="modal-textarea" id="debugIntentUser" readonly style="min-height:120px; margin-top:6px; opacity:.85;"></textarea>
            <div class="modal-footer" style="justify-content:flex-start; margin:6px 0;">
                <button id="debugIntentRun" class="btn-copy">${t('ai.debug.testIntent')}</button>
                <span id="debugIntentState" class="modal-hint"></span>
            </div>
            <pre id="debugIntentResult" style="white-space:pre-wrap; font-size:11px; max-height:200px; overflow:auto;"></pre>

            <hr style="margin:14px 0; opacity:.2;">
            <strong style="font-size:12px;">${t('ai.debug.patchSection')}</strong>
            <textarea class="modal-textarea" id="debugPatchSystem" style="min-height:180px;"></textarea>
            <textarea class="modal-textarea" id="debugPatchUser" readonly style="min-height:160px; margin-top:6px; opacity:.85;"></textarea>
            <div class="modal-footer" style="justify-content:flex-start; margin:6px 0;">
                <button id="debugPatchRun" class="btn-copy">${t('ai.debug.testPatch')}</button>
                <button id="debugPatchWrite" class="btn-copy" style="display:none;">${t('ai.debug.writeToScore')}</button>
                <span id="debugPatchState" class="modal-hint"></span>
            </div>
            <pre id="debugPatchResult" style="white-space:pre-wrap; font-size:11px; max-height:200px; overflow:auto;"></pre>

            <div class="modal-footer">
                <button id="debugCloseBtn">${t('common.close')}</button>
            </div>
        </div>`;
    document.body.appendChild(modal);

    const intentSystemArea = modal.querySelector('#debugIntentSystem') as HTMLTextAreaElement;
    const patchSystemArea = modal.querySelector('#debugPatchSystem') as HTMLTextAreaElement;
    const intentUserArea = modal.querySelector('#debugIntentUser') as HTMLTextAreaElement;
    const patchUserArea = modal.querySelector('#debugPatchUser') as HTMLTextAreaElement;
    const intentResult = modal.querySelector('#debugIntentResult') as HTMLElement;
    const patchResult = modal.querySelector('#debugPatchResult') as HTMLElement;
    const intentState = modal.querySelector('#debugIntentState') as HTMLElement;
    const patchState = modal.querySelector('#debugPatchState') as HTMLElement;
    const intentBtn = modal.querySelector('#debugIntentRun') as HTMLButtonElement;
    const patchBtn = modal.querySelector('#debugPatchRun') as HTMLButtonElement;
    const writeBtn = modal.querySelector('#debugPatchWrite') as HTMLButtonElement;

    intentSystemArea.value = intentSystem;
    patchSystemArea.value = patchSystem;

    const scan = scanImprovDescription(options.extraPrompt);
    const plan = resolveImprovPlan({ scan, base: options.base });
    intentUserArea.value = buildIntentUserPrompt({
        score: options.score,
        base: options.base,
        scan,
        plan,
    });

    const close = (): void => {
        document.body.removeChild(modal);
    };
    modal.querySelector('#debugCloseBtn')?.addEventListener('click', close);
    modal.addEventListener('click', (e) => {
        if (e.target === modal) close();
    });

    // ---- 意图解析 ----
    intentBtn.addEventListener('click', async () => {
        if (!apiKey) {
            intentState.textContent = t('ai.debug.noApiKey');
            return;
        }
        intentBtn.disabled = true;
        intentState.textContent = t('ai.debug.requesting');
        intentResult.textContent = '';
        try {
            const response = await callDeepSeek({
                system: intentSystemArea.value,
                user: intentUserArea.value,
                apiKey,
                temperature: IMPROV_AI_CONFIG.intent.temperature,
                maxTokens: IMPROV_AI_CONFIG.intent.maxTokens,
            });
            if (response.error) {
                intentState.textContent = response.error;
                return;
            }
            const parsed = parseImprovIntentResponse(response.content);
            intentState.textContent = t('ai.debug.done');
            intentResult.textContent = [
                t('ai.debug.rawResponse'),
                response.content,
                '',
                t('ai.debug.parseResult'),
                JSON.stringify(parsed, null, 2),
            ].join('\n');
        } finally {
            intentBtn.disabled = false;
        }
    });

    // ---- 表现扩展（先本地底稿） ----
    let localNotes: Note[] | null = null;
    let localOptions: ResolvedImprovOptions | null = null;
    let localHarmony: HarmonyMeasure[] | null = null;
    let localPhrases: PhrasePlan[] | null = null;
    let localMaxLeap = 0;
    let localResidual = '';

    const generateLocal = async (): Promise<boolean> => {
        patchState.textContent = t('ai.debug.generatingLocal');
        const pipeline = await runImprovPipeline({
            score: options.score,
            base: options.base,
            extraPrompt: options.extraPrompt,
            apiKey: null,
            seed: 1,
        });
        if (pipeline.fatal || !pipeline.local || !pipeline.notes) {
            patchState.textContent = pipeline.error ?? t('ai.pipeline.localFailed');
            return false;
        }
        localNotes = pipeline.notes;
        localOptions = pipeline.local.options;
        localHarmony = pipeline.local.harmony;
        localPhrases = pipeline.local.phrases;
        localMaxLeap = pipeline.local.maxLeapSemitones;
        localResidual = collectResidualText(pipeline.scan);
        patchUserArea.value = buildPatchUserPrompt({
            score: options.score,
            local: pipeline.local,
            residualText: localResidual,
        });
        patchState.textContent = t('ai.debug.localDraftReady');
        return true;
    };

    patchBtn.addEventListener('click', async () => {
        if (!apiKey) {
            patchState.textContent = t('ai.debug.noApiKey');
            return;
        }
        if (!localNotes || !localOptions || !localHarmony || !localPhrases) {
            const ok = await generateLocal();
            if (!ok) return;
        }
        patchBtn.disabled = true;
        patchState.textContent = t('ai.debug.requesting');
        patchResult.textContent = '';
        // 上一轮的写谱按钮不能留到本轮：闭包里是旧底稿与旧应用结果
        writeBtn.style.display = 'none';
        writeBtn.onclick = null;
        try {
            const response = await callDeepSeek({
                system: patchSystemArea.value,
                user: patchUserArea.value,
                apiKey,
                temperature: IMPROV_AI_CONFIG.patch.temperature,
                maxTokens: IMPROV_AI_CONFIG.patch.maxTokens,
            });
            if (response.error) {
                patchState.textContent = response.error;
                return;
            }
            const parsed = parseImprovPatchesResponse(
                response.content, IMPROV_AI_CONFIG.patch.maxPatches,
            );
            if (parsed.error) {
                patchState.textContent = parsed.error;
                patchResult.textContent = [t('ai.debug.rawResponse'), response.content].join('\n');
                return;
            }
            if (!localNotes || !localOptions || !localHarmony || !localPhrases) return;
            const applied = applyPerformancePatches(
                localNotes,
                parsed.patches,
                localOptions,
                LOCAL_IMPROV_CONFIG.playability,
                localHarmony,
                localPhrases,
                localMaxLeap,
                IMPROV_AI_CONFIG.patch.maxPatches,
            );
            patchState.textContent = applied.reverted
                ? t('ai.debug.applyRejected')
                : t('ai.debug.appliedCount', {
                    applied: applied.applied,
                    dropped: applied.dropped.length,
                });
            patchResult.textContent = [
                t('ai.debug.rawResponse'),
                response.content,
                '',
                t('ai.debug.parseWarnings'),
                JSON.stringify(parsed.warnings, null, 2),
                '',
                t('ai.debug.applyStats'),
                JSON.stringify({
                    applied: applied.applied,
                    reverted: applied.reverted,
                    dropped: applied.dropped,
                    finalErrors: applied.finalErrors,
                }, null, 2),
            ].join('\n');

            if (options.onWriteScore && !applied.reverted) {
                writeBtn.style.display = '';
                writeBtn.onclick = (): void => {
                    options.onWriteScore?.(applied.notes, localOptions as ResolvedImprovOptions);
                    options.onStatus?.(t('ai.debug.writtenToScore'), 'success');
                };
            }
        } finally {
            patchBtn.disabled = false;
        }
    });

    // 打开时先生成一次底稿，方便直接看拍位表
    void generateLocal();
}
