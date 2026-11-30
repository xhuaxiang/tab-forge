/**
 * localImprovForm — 本地即兴生成面板的事件绑定。
 *
 * 只做三件事：把 config 灌进下拉、读当前乐谱元数据、把生成结果交给
 * scoreStore.loadNotes。生成算法本身全在 core/utils/improv 里。
 */

import { $, setStatus } from '../dom.ts';
import { scoreStore } from '../../core/stores/scoreStore.ts';
import type {
    ImprovBriefOptions,
    LocalDensity,
    LocalStyle,
    ResolvedImprovOptions,
    ScaleType,
} from '../../core/types/improv/index.ts';
import {
    LOCAL_DENSITIES,
    LOCAL_STYLES,
    SCALE_TYPES,
} from '../../core/types/improv/index.ts';
import { LOCAL_IMPROV_CONFIG, LOCAL_PROGRESSIONS } from '../../core/config.ts';
import {
    buildGenerationOptions,
    generateLocalImprovisation,
    matchGlobalPractice,
    progressionEquals,
    resolveImprovPlan,
    scanImprovDescription,
} from '../../core/utils/improv/index.ts';
import { t } from '../../core/i18n/index.ts';
import { trackImprovGenerated } from '../analytics.ts';
import { buildImprovSummary } from './improvSummary.ts';
import { refreshLocalImprovOptions } from './improvRefresh.ts';
import { clearLocalSummarySnapshot, setLocalSummarySnapshot } from './improvSummaryState.ts';

function readOption<T extends string>(
    id: string,
    options: readonly T[],
    fallback: T,
): T {
    const value = (document.getElementById(id) as HTMLSelectElement | null)?.value;
    return value !== undefined && (options as readonly string[]).includes(value)
        ? value as T
        : fallback;
}

function readLocalDescription(): string {
    return (document.getElementById('localImprovDescription') as HTMLTextAreaElement | null)?.value ?? '';
}

function readChordsPerMeasure(): number {
    const value = Number(
        (document.getElementById('localChordsPerMeasure') as HTMLSelectElement | null)?.value,
    );
    return LOCAL_IMPROV_CONFIG.chordsPerMeasure.options.includes(value)
        ? value
        : LOCAL_IMPROV_CONFIG.chordsPerMeasure.default;
}

function setSelectValue(id: string, value: string): void {
    const select = document.getElementById(id) as HTMLSelectElement | null;
    if (select && Array.from(select.options).some(option => option.value === value)) {
        select.value = value;
    }
}

function matchProgression(
    steps: ResolvedImprovOptions['progression'],
): (typeof LOCAL_PROGRESSIONS)[number] | undefined {
    return LOCAL_PROGRESSIONS.find(option => progressionEquals(option.steps, steps));
}

/** 把最终选项回写到控件，避免描述覆盖后下拉框还停在旧值 */
function syncLocalControls(options: ResolvedImprovOptions): void {
    setSelectValue('localNumMeasures', String(options.numMeasures));
    setSelectValue('localStyle', options.style);
    setSelectValue('localScaleType', options.scaleType);
    setSelectValue('localDensity', options.density);
    setSelectValue('keySelect', options.key);
    setSelectValue('timeSigSelect', options.timeSignature);

    const progressionValue = matchProgression(options.progression)?.value;
    if (progressionValue) setSelectValue('localProgression', progressionValue);
}

/** 读取控件 + 乐谱元数据，作为 plan 的 ui 来源底稿 */
function readLocalBase(): ImprovBriefOptions {
    const config = LOCAL_IMPROV_CONFIG;
    const numValue = (document.getElementById('localNumMeasures') as HTMLSelectElement | null)?.value;
    const parsed = numValue === undefined || numValue === '' ? NaN : Number(numValue);
    const numMeasures = Number.isFinite(parsed)
        ? parsed
        : config.defaults.numMeasures;
    const scoreTimeSignature = scoreStore.score.timeSignature;
    const timeSignature = config.timeSignatures.includes(scoreTimeSignature)
        ? scoreTimeSignature
        : config.defaults.timeSignature;
    const selected = LOCAL_PROGRESSIONS.find(option =>
        option.value === (document.getElementById('localProgression') as HTMLSelectElement | null)?.value);

    return {
        numMeasures,
        key: scoreStore.score.key || undefined,
        scaleType: readOption<ScaleType>(
            'localScaleType', SCALE_TYPES, config.defaults.scaleType,
        ),
        style: readOption<LocalStyle>(
            'localStyle', LOCAL_STYLES, config.defaults.style,
        ),
        density: readOption<LocalDensity>(
            'localDensity', LOCAL_DENSITIES, config.defaults.density,
        ),
        timeSignature,
        progression: selected?.steps,
        chordsPerMeasure: readChordsPerMeasure(),
    };
}

function handleLocalGenerate(): void {
    const statusEl = document.getElementById('localImprovStatus');
    const button = document.getElementById('localImprovBtn') as HTMLButtonElement | null;
    // 每次点「生成」都要有新乐句；种子只在本次生成内保证可复现。
    const seed = Math.floor(Math.random() * 0x100000000) >>> 0;

    if (button) {
        button.disabled = true;
        button.textContent = t('improv.generating');
    }

    // 新一轮生成开始即丢弃旧快照：失败时切语言不能把错误条覆盖成上次摘要
    clearLocalSummarySnapshot();
    try {
        const description = readLocalDescription().trim();
        const scan = scanImprovDescription(description);
        const plan = resolveImprovPlan({ scan, base: readLocalBase() });
        const built = buildGenerationOptions({
            plan,
            scan,
            score: {
                key: scoreStore.score.key || undefined,
                tuning: { ...scoreStore.score.tuning },
            },
            seed,
            practice: matchGlobalPractice(scan)?.value,
        });
        const result = generateLocalImprovisation(built.options);

        // 描述可能覆盖拍号/调性；先落到 store，loadNotes 才会按新拍号切小节。
        scoreStore.beginBatch();
        try {
            if (scoreStore.score.timeSignature !== result.options.timeSignature) {
                scoreStore.setTimeSignature(result.options.timeSignature);
            }
            if (scoreStore.score.key !== result.options.key) {
                scoreStore.setKey(result.options.key);
            }
            scoreStore.loadNotes(result.notes, result.options.numMeasures);
        } finally {
            scoreStore.endBatch();
        }
        syncLocalControls(result.options);

        const summary = buildImprovSummary(result, seed, description, plan, built);
        setLocalSummarySnapshot({ result, seed, description, plan, built });
        setStatus(t('improv.localDone', { style: result.options.style }), 'success');
        trackImprovGenerated();
        if (statusEl) statusEl.textContent = summary;
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setStatus(t('improv.localFailedWith', { message }), 'error');
        if (statusEl) statusEl.textContent = t('improv.errorPrefix', { message });
    } finally {
        if (button) {
            button.disabled = false;
            button.textContent = t('improv.generateLocal');
        }
    }
}

export function initLocalImprovForm(): void {
    refreshLocalImprovOptions();
    $('localImprovBtn')?.addEventListener('click', handleLocalGenerate);
}
