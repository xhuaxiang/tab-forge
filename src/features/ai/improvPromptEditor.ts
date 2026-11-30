/**
 * improvPromptEditor — 新「本地底稿 + AI 扩展」两段提示词的编辑与存储。
 *
 * 两个存储键分别对应「意图解析（intent）」与「表现扩展（patch）」。存的是
 * 可编辑的专业性描述；机器契约由 compose*SystemPrompt 在发请求前恒定追加，
 * 不展示、不可编辑。
 *
 * 旧的「需求解析（brief）」键不再读取；`TabForge_CustomImprovBriefPrompt`
 * 与旧 `TabForge_CustomSystemPrompt` 都不参与新流程，这里只检测并提示，
 * 不自动读取生效、也不自动迁移。
 * 本文件不 import `app/dom.ts`：状态展示通过 `onStatus` 回调由 app 层传入。
 */

import { t } from '../../core/i18n/index.ts';
import { readStorage, writeStorage } from '../storage.ts';
import { DEFAULT_INTENT_PROMPT, composeIntentSystemPrompt, stripIntentContract } from './improvIntentPrompt.ts';
import { DEFAULT_PATCH_PROMPT, composePatchSystemPrompt, stripPatchContract } from './improvPatchPrompt.ts';

const INTENT_STORAGE_KEY = 'TabForge_CustomImprovIntentPrompt';
const PATCH_STORAGE_KEY = 'TabForge_CustomImprovPatchPrompt';
/** 旧提示词键：只检测，不读取生效 */
const LEGACY_STORAGE_KEYS = [
    'TabForge_CustomImprovBriefPrompt',
    'TabForge_CustomSystemPrompt',
] as const;

/** 自定义 intent 描述（已剥掉内嵌契约）；未设置为 null */
export async function getCustomIntentPrompt(): Promise<string | null> {
    const raw = await readStorage(INTENT_STORAGE_KEY);
    return raw ? stripIntentContract(raw) : null;
}

/** 自定义 patch 描述（已剥掉内嵌契约）；未设置为 null */
export async function getCustomPatchPrompt(): Promise<string | null> {
    const raw = await readStorage(PATCH_STORAGE_KEY);
    return raw ? stripPatchContract(raw) : null;
}

export async function saveCustomIntentPrompt(prompt: string): Promise<void> {
    await writeStorage(INTENT_STORAGE_KEY, prompt);
}

export async function saveCustomPatchPrompt(prompt: string): Promise<void> {
    await writeStorage(PATCH_STORAGE_KEY, prompt);
}

/** 编辑器预填值：自定义优先，否则默认描述 */
export async function getEditableIntentPrompt(): Promise<string> {
    const custom = await getCustomIntentPrompt();
    return custom?.trim() ? custom : DEFAULT_INTENT_PROMPT;
}

export async function getEditablePatchPrompt(): Promise<string> {
    const custom = await getCustomPatchPrompt();
    return custom?.trim() ? custom : DEFAULT_PATCH_PROMPT;
}

/** 发请求用的完整 system prompt（描述 + 代码追加的契约） */
export async function getEffectiveIntentPrompt(): Promise<string> {
    return composeIntentSystemPrompt(await getEditableIntentPrompt());
}

export async function getEffectivePatchPrompt(): Promise<string> {
    return composePatchSystemPrompt(await getEditablePatchPrompt());
}

export interface ImprovPromptEditorOptions {
    /** 状态回调；由 app 层传入（本文件不碰 app/dom） */
    onStatus?: (message: string, kind?: 'info' | 'success' | 'error') => void;
}

/** 打开两段提示词的编辑弹窗 */
export function openImprovPromptEditor(options: ImprovPromptEditorOptions = {}): void {
    void (async () => {
        const [intent, patch, ...legacyPrompts] = await Promise.all([
            getEditableIntentPrompt(),
            getEditablePatchPrompt(),
            ...LEGACY_STORAGE_KEYS.map(key => readStorage(key)),
        ]);
        const hasLegacy = legacyPrompts.some(value => value !== null && value.trim() !== '');
        buildModal(intent, patch, hasLegacy, options);
    })();
}

function buildModal(
    intent: string,
    patch: string,
    hasLegacy: boolean,
    options: ImprovPromptEditorOptions,
): void {
    const modal = document.createElement('div');
    modal.className = 'modal-overlay';
    modal.innerHTML = `
        <div class="modal-content">
            <h3>${t('ai.editor.improvTitle')}</h3>
            <p class="modal-hint">${t('ai.editor.improvHint')}</p>
            <div class="modal-footer" style="justify-content:flex-start; gap:6px; margin:0 0 4px;">
                <strong style="font-size:12px;">${t('ai.editor.intentHeading')}</strong>
                <button id="improvIntentRestore" class="btn-copy" style="margin-left:auto;">${t('common.restoreDefault')}</button>
            </div>
            <textarea class="modal-textarea" id="improvIntentTextarea" style="min-height:160px;"></textarea>
            <div class="modal-footer" style="justify-content:flex-start; gap:6px; margin:10px 0 4px;">
                <strong style="font-size:12px;">${t('ai.editor.patchHeading')}</strong>
                <button id="improvPatchRestore" class="btn-copy" style="margin-left:auto;">${t('common.restoreDefault')}</button>
            </div>
            <textarea class="modal-textarea" id="improvPatchTextarea" style="min-height:200px;"></textarea>
            <p class="modal-hint" id="improvLegacyNotice" style="display:${hasLegacy ? 'block' : 'none'};">
                ${t('ai.editor.legacyPromptWarning')}
            </p>
            <div class="modal-footer">
                <button id="improvPromptCancelBtn">${t('common.cancelTitle')}</button>
                <button id="improvPromptSaveBtn" class="btn-copy">${t('common.save')}</button>
            </div>
        </div>`;
    document.body.appendChild(modal);

    const intentArea = modal.querySelector('#improvIntentTextarea') as HTMLTextAreaElement;
    const patchArea = modal.querySelector('#improvPatchTextarea') as HTMLTextAreaElement;
    intentArea.value = intent;
    patchArea.value = patch;

    const close = (): void => {
        document.body.removeChild(modal);
    };

    modal.querySelector('#improvIntentRestore')?.addEventListener('click', () => {
        intentArea.value = DEFAULT_INTENT_PROMPT;
    });
    modal.querySelector('#improvPatchRestore')?.addEventListener('click', () => {
        patchArea.value = DEFAULT_PATCH_PROMPT;
    });
    modal.querySelector('#improvPromptCancelBtn')?.addEventListener('click', close);
    modal.querySelector('#improvPromptSaveBtn')?.addEventListener('click', async () => {
        await saveCustomIntentPrompt(intentArea.value);
        await saveCustomPatchPrompt(patchArea.value);
        close();
        options.onStatus?.(t('ai.debug.promptSaved'), 'success');
    });
    modal.addEventListener('click', (e) => {
        if (e.target === modal) close();
    });
    intentArea.focus();
}
