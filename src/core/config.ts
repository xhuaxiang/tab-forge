/**
 * config — 应用全局默认配置（单一来源）
 *
 * 集中定义乐谱全局默认与 AI 即兴生成配置，页面 UI 与业务逻辑统一从这里读。
 */

import { STANDARD_TUNING, type Note, type Tuning } from './types/index.ts';
import type {
    LocalImprovConfig,
    ProgressionStep,
    SlotRole,
} from './types/improv/index.ts';

// ============================================================
// 埋点（当前只接网页构建）
// ============================================================

/** 总开关；关闭后 transport 不发任何请求 */
export const ANALYTICS_ENABLED = true;

/**
 * 上报地址。
 *
 * 网页构建用相对路径（同源 Pages Functions）；扩展内相对路径会解析到
 * `chrome-extension://`，以后接扩展时改成绝对地址。
 */
export const ANALYTICS_ENDPOINT = '/api/hit';

/** 应用版本，构建时从 package.json 注入 */
export const APP_VERSION = __APP_VERSION__;

/** 乐谱全局默认（调性 / BPM / 调弦 / 拍号） */
export const SCORE_DEFAULTS = {
    /** 调性 */
    key: 'C',
    /** BPM */
    bpm: 90,
    /** 调弦 */
    tuning: { ...STANDARD_TUNING } as Tuning,
    /** 拍号 */
    timeSignature: '4/4',
};

/** 反复结束记号的默认演奏遍数（2 = |: … :| 连奏两遍） */
export const REPEAT_DEFAULT_COUNT = 2;

/** 反复遍数上限：GP5 以单字节存储，alphaTab 自身不做额外限制 */
export const REPEAT_MAX_COUNT = 255;

/** 跳跃号最大编号：alphaTab MasterBar.MaxAlternateEndings = 8 */
export const REPEAT_MAX_ENDING = 8;

// ============================================================
// 渲染 / 播放可调参数
// ============================================================

/**
 * 播放引擎取值（唯一来源）。
 *
 * 与 index.html 的 `#engineSelect` option value 对应——HTML 改了就静默回落到默认引擎，
 * 所以启动时会自检（见 app/eventHandlers.ts 的 `warnOnDomValueDrift`）。
 */
export const PLAYBACK_ENGINES = ['ks', 'alphatab'] as const;

export type PlaybackEngine = (typeof PLAYBACK_ENGINES)[number];

/** 默认播放引擎：SoundFont（GM 采样，支持推弦/揉弦与力度；合成器是物理合成、无表情） */
export const DEFAULT_PLAYBACK_ENGINE: PlaybackEngine = 'alphatab';

/** 把 DOM 上取到的字符串收敛成 PlaybackEngine（不合法时返回 false，调用方决定回落） */
export function isPlaybackEngine(v: string | null | undefined): v is PlaybackEngine {
    return v != null && (PLAYBACK_ENGINES as readonly string[]).includes(v);
}

/**
 * 谱面显示模式取值（唯一来源）。
 *
 * `tab` = 只画六线谱（alphaTab 原生支持，休止符/拍号都落在六线上）；
 * `scoretab` = 五线谱 + 六线谱（alphaTab 会隐藏六线上的休止符）。
 * 与 index.html 的 `#displayModeSelect` option value 对应，启动时同样做漂移自检。
 */
export const DISPLAY_MODES = ['tab', 'scoretab'] as const;

export type DisplayMode = (typeof DISPLAY_MODES)[number];

/** 默认显示模式：六线谱（即兴练习的主视图，且六线上能看到休止符） */
export const DEFAULT_DISPLAY_MODE: DisplayMode = 'tab';

/** 把 DOM 上取到的字符串收敛成 DisplayMode（不合法时返回 false，调用方决定回落） */
export function isDisplayMode(v: string | null | undefined): v is DisplayMode {
    return v != null && (DISPLAY_MODES as readonly string[]).includes(v);
}

/** alphaTab 整体显示缩放（含字体），适配紧凑布局 */
export const ALPHATAB_DISPLAY_SCALE = 0.75;

/**
 * alphaTab 轨道的默认音量（0-16，16=最大）与声像（0-16，8=居中）。
 *
 * 由 scoreAdapter 写进 `PlaybackInformation`，只影响 SoundFont 引擎。
 */
export const ALPHATAB_DEFAULT_VOLUME = 15;
export const ALPHATAB_DEFAULT_BALANCE = 8;

/** 乐谱无标题时的轨道名兜底（alphaTab 轨道/短名） */
export const DEFAULT_TRACK_NAME = 'Guitar';
export const DEFAULT_TRACK_NAME_SHORT = 'G';

/**
 * 扫弦每弦间隔（毫秒）
 *
 * 渲染侧（alphaTab scoreAdapter）与播放侧（karplus scheduling）共用同一个值，
 * 改这里两边一致——此前两边各写一份 12，靠注释保持同步。
 */
export const STRUM_INTERVAL_MS = 12;

/** 琶音每弦间隔（毫秒），同 {@link STRUM_INTERVAL_MS} */
export const ARPEGGIO_INTERVAL_MS = 40;

/**
 * 力度 → 音量系数（Karplus 引擎用；SoundFont 侧走 alphaTab 的 dynamics）。
 *
 * accent 抬、soft 压，差距别太小——1.0 附近听不出重音，律动就没了。
 */
export const DYNAMICS_VOLUME_FACTOR: Record<'soft' | 'accent', number> = {
    soft: 0.65,
    accent: 1.35,
};

/**
 * 拍位自动重音总开关。
 *
 * 默认关闭：播放只认谱面显式 `dynamics`（alphaTab 渲染的轻重标识），
 * 未标注的音符不再按拍位额外派生重音，保证听感与谱面一致。
 * 置 true 时，未显式标注的音符在强拍上按 {@link METRIC_ACCENT_DYNAMICS}
 * 派生重音；显式标注永远优先。
 */
export const AUTO_METRIC_ACCENT = false;

/**
 * 拍位角色 → 派生力度（唯一策略表）。
 *
 * 只派生强拍重音：4/4 的第 2、4 拍是 backbeat，按理论弱拍压成 soft 会把律动压反；
 * “轻音”仍只由显式 `dynamics: 'soft'` 触发。
 * 角色判定复用 `core/utils/improv/rhythm.ts` 的 classifySlotRole，不另写拍号规则。
 */
export const METRIC_ACCENT_DYNAMICS: Record<SlotRole, Note['dynamics']> = {
    strong: 'accent',
    weak: undefined,
    passing: undefined,
};

/**
 * 推弦幅度档位 → 显示标签（0.25=1/4 音，0.5=1/2 音，1=全音）。
 *
 * 状态栏提示用；新增档位只在这里加。
 */
export const BEND_AMOUNT_LABELS: Record<number, string> = {
    0.25: '1/4',
    0.5: '1/2',
    1: 'Full',
};

/** 人工/捏弦泛音的默认触弦点：相对按弦位置的品位差，12 = 高八度；常用 5 / 7 / 12 */
export const DEFAULT_HARMONIC_FRET = 12;

/** 人工/捏弦泛音触弦点的合法范围（相对按弦位置的品位差） */
export const HARMONIC_FRET_MIN = 1;
export const HARMONIC_FRET_MAX = 24;

/**
 * Karplus 引擎的奏法与输出音量参数。
 *
 * SoundFont 侧由 alphaTab 的 MIDI 生成器处理，不读这里；
 * 这些值只决定合成器听起来是否像那么回事，别当成乐理规则。
 */
export const KARPLUS_ARTICULATION = {
    /**
     * Karplus 输出总增益。
     *
     * KS 缓冲本身已与 SoundFont 同量级（起音约 -20dBFS），但单音
     * volume 0.5 与 masterGain 0.5 会再压 12dB；这里补回链路衰减。
     */
    masterGain: 2.0,
    /** 手掌闷音的最长发声（秒） */
    palmMuteMaxSec: 0.18,
    /** 制音/死音的最长发声（秒） */
    deadNoteMaxSec: 0.08,
    /** Let Ring 额外延长（秒） */
    letRingExtraSec: 0.8,
    /** 断音时值缩短系数 */
    staccatoDurationFactor: 0.5,
    /** 手掌闷音音量系数 */
    palmMuteVolumeFactor: 0.7,
    /** 制音音量系数 */
    deadNoteVolumeFactor: 0.5,
    /** 泛音音量系数 */
    harmonicVolumeFactor: 0.9,
    /** 手掌闷音在 palmMuteDecaySec 内衰减到该比例（仅 Karplus） */
    palmMuteDecayTarget: 0.15,
    /** 手掌闷音衰减时长（秒，仅 Karplus） */
    palmMuteDecaySec: 0.12,
    /** 手掌闷音的低通截止上限（Hz；再高也不超过琴体预设） */
    palmMuteLowpassFreq: 1800,
    /** 手掌闷音的共振增益上限（不超过琴体预设） */
    palmMuteResonanceGain: 2.0,
    /**
     * 正常音在记谱时值内衰减到的电平比例（仅 Karplus）。
     * 基频理论目标是 0.5 ≈ -6dB；叠加反馈滤波损失后实测末尾
     * -8 ~ -14dB（音区相关）。0.1 会让半秒以上的音明显偏短。
     */
    normalDecayTarget: 0.5,
    /**
     * 高音区反馈滤波衰减的起止频率（Hz）。
     *
     * 反馈低通在基频处的衰减会按圈数累计：880Hz 以上若不减弱滤波，
     * sustain 末尾会比 {@link normalDecayTarget} 低几十 dB，高音会“早死”。
     */
    highFreqDampingStartHz: 150,
    highFreqDampingEndHz: 900,
    /** 高音区反馈滤波强度保留比例（0 = 完全不滤，1 = 保留原权重） */
    highFreqDampingFloor: 0.05,
    /** 缓冲区结尾淡出时长（秒），避免硬切咔哒 */
    tailFadeSec: 0.02,
    /** 音符停止/释放的淡出时长（秒） */
    releaseSec: 0.03,
    /** 实时发声时长的下限（秒）：极短音也留出起音与释音 */
    minSoundSec: 0.05,
    /** 记谱时值之后的自然衰减尾音（秒）；缓冲区预拉长时随内容一起放大 */
    noteTailSec: 0.2,
    /**
     * 自然收尾的淡出时长（秒）。
     *
     * 播放到最后一个音符的实际发声终点后，用这段长淡出释放剩余尾音与共享
     * 混响，而不是在谱面结束时用 {@link releaseSec} 硬切。用户手动
     * stop/pause 仍走短淡出，只有「播完」才用这个值。
     *
     * 完成回调固定等满这段淡出；末音全是制音/闷音（不送混响）时也会有
     * 这段静音等待，换取播完判定与听感一致。
     */
    naturalEndFadeSec: 0.5,
    /**
     * 播放变速倍率的上限，缓冲区预拉长与 playbackRate 目标**两侧共用**。
     *
     * 覆盖推弦与技法链（击/勾/滑）：合法品位 0–24，同弦 0→24 品的频率比
     * 正好是 2^(24/12) = 4×。上限压得太低会把大跨度滑音夹低一个八度
     * （音高错比静音更隐蔽），只用来防异常输入把缓冲区/音高拉到不可控范围。
     * 两侧不同步会让缓冲先于实时时值放完，等于退回「技法吞时值」。
     *
     * 使用点（改这个值时必须一起核对）：
     *   - karplusTiming.clampPlaybackRateScale / karplusBufferTiming（缓冲拉长）
     *   - guitarEngine.bendNote（推弦速率，只夹上界）
     *   - guitarEngine.glideTo（击/勾/滑速率，只夹上界以保留下滑的 <1）
     *   - guitarEngine.rearticulate（目标点重新激励速率，与 glideTo 同源换算）
     */
    maxPlaybackRateScale: 4,
    /** 推弦：拨弦后多久开始上弯（秒），先让起音站稳 */
    bendStartSec: 0.05,
    /** 推弦上弯时长（秒） */
    bendTimeSec: 0.12,
    /** 推弦释放：在音符结束前多久开始回弹（秒） */
    bendReleaseLeadSec: 0.15,
    /** 推弦释放回弹时长（秒） */
    bendReleaseTimeSec: 0.1,
    /**
     * 揉弦深度（playbackRate 相对 1 的调制幅度，0.012 ≈ ±20 音分）。
     * 揉弦是对原速的对称调制，与推弦的缓冲预拉长倍率无关。
     */
    vibratoDepth: 0.012,
    /** 揉弦频率（Hz） */
    vibratoRate: 5.5,
    /** 揉弦在拨弦后多久开始（秒），避开起音 */
    vibratoStartSec: 0.08,
    // ---- 技法连接：相对源音音量的系数 ----
    /** 击弦相对源音音量的系数 */
    hammerOnVolumeFactor: 1.2,
    /** 勾弦相对源音音量的系数 */
    pullOffVolumeFactor: 0.8,
    /** 滑弦相对源音音量的系数 */
    slideVolumeFactor: 1.2,
    /** 推弦相对源音音量的系数 */
    bendVolumeFactor: 1.3,
    // ---- 短音缩放与技法时序 ----
    /**
     * 击弦音高跳变时长（秒）。真实击弦在约一个弦周期内完成音高切换
     * （2–5ms）；20ms 以上会被听成连续的「滑过去」而不是敲击。
     */
    hammerOnSec: 0.004,
    /** 勾弦音高跳变时长（秒），同上 */
    pullOffSec: 0.003,
    /** 滑弦时长（秒）；短音按自身时值封顶。真滑音保留连续音高变化 */
    slideSec: 0.15,
    /** 滑弦的最短时长（秒） */
    slideMinSec: 0.02,
    // ---- 击/勾弦目标点的重新激励 ----
    /**
     * 目标点短促激励电平（相对缓冲区原始幅度，还会乘上面的持续段系数）。
     *
     * 旧缓冲在目标时刻已经衰减掉约 14dB，且高频只剩约 1/7；只改增益听起来
     * 仍是「同一根弦滑过去」。复用源缓冲开头的拨弦瞬态按目标倍率重放一次，
     * 再叠一个短包络，才能给出「敲击/勾动」的起音。
     */
    hammerOnAttackGain: 0.4,
    /** 勾弦目标点的重新激励电平；勾弦本身带手指拨动，通常比击弦更亮更响 */
    pullOffAttackGain: 0.7,
    /**
     * 重新激励的起音时长（秒），避免增益硬起产生咔哒。
     *
     * 激励层一直持续到该音的可听终点（目标音自己的自然衰减），不再用固定
     * 短包络：旧缓冲到目标时刻高频已衰减，提前收掉激励会让尾音发闷。
     */
    techniqueAttackRiseSec: 0.002,
    /**
     * 旧激励层的交叉淡出时长（秒）：链式技法换目标、滑弦/推弦/揉弦接管、
     * 停止音符时共用，避免固定音高的旧层与新音高叠在一起。
     */
    techniqueAttackFadeSec: 0.03,
    /** 缺少可复用音符时，技法目标音兜底发声时长（秒） */
    techniqueFallbackDurationSec: 0.6,
    /** 缺少可复用音符时，技法目标音兜底音量 */
    techniqueFallbackVolume: 0.6,
    /** 推弦持音的最短时长（秒），用于极短音的时序换算 */
    bendMinHoldSec: 0.05,
    /** 推弦起始延迟占时值的比例上限（短音按比例提前） */
    bendStartRatio: 0.2,
    /** 推弦上弯时长占时值的比例上限 */
    bendRiseRatio: 0.5,
    /** 推弦上弯的最短时长（秒） */
    bendMinRiseSec: 0.02,
    /** 推弦释放提前量占时值的比例上限 */
    bendReleaseLeadRatio: 0.3,
    /** 推弦回弹时长占时值的比例上限 */
    bendReleaseTimeRatio: 0.2,
    /** 揉弦起始延迟占时值的比例上限 */
    vibratoStartRatio: 0.25,
    /** 揉弦深度渐入时长（秒） */
    vibratoFadeInSec: 0.08,
    /** 揉弦渐入时长占时值的比例上限 */
    vibratoFadeRatio: 0.4,
    /** 短音也要保证的 LFO 周期数（用于提高速率） */
    vibratoMinCycles: 1.5,
    /** 揉弦速率上限（Hz） */
    vibratoMaxRate: 12,
} as const;

/**
 * Karplus 混音总线（琴体三频段、限幅、共享混响与声像）。
 *
 * 与 {@link KARPLUS_ARTICULATION} 的分工：那边管单个音符的技法与包络，
 * 这里管所有音符汇入 master 之前的整体音色与空间。SoundFont 侧不读。
 */
export const KARPLUS_MIX = {
    /** 低音弦（5–6 弦）高通截止（Hz），去掉次低频隆隆声 */
    highpassLowStringHz: 55,
    /** 中音弦（3–4 弦）高通截止（Hz） */
    highpassMidStringHz: 70,
    /** 高音弦（1–2 弦）高通截止（Hz） */
    highpassHighStringHz: 90,
    /** 高通 Q（0.7 ≈ Butterworth，无明显峰） */
    highpassQ: 0.7,
    /** 总线限幅器阈值（dB） */
    limiterThresholdDb: -3,
    /** 限幅器拐点宽度（dB），0 = 硬拐点，只削峰值 */
    limiterKneeDb: 0,
    /** 限幅比 */
    limiterRatio: 20,
    /** 起音时间（秒），要短于拨弦瞬态 */
    limiterAttackSec: 0.003,
    /** 释放时间（秒） */
    limiterReleaseSec: 0.15,
    /** 共享混响：湿声返回电平（相对干声） */
    roomWet: 0.1,
    /** IR 时长（秒） */
    roomDurationSec: 1.2,
    /** IR 指数衰减强度：越大衰减越快 */
    roomDecay: 2.5,
    /** IR 随机种子，保证每次启动得到同一脉冲响应 */
    roomSeed: 0x5eed,
    /** IR 起音前留白（秒），让混响只做湿声 */
    roomPreDelaySec: 0.003,
    /** IR 噪声低通（Hz），避免混响过亮 */
    roomLowpassHz: 5000,
    /** 声像步进：每根弦相对中心的偏移量 */
    panStep: 0.08,
    /** 声像中心弦号（3.5 = 3/4 弦之间），低弦偏左、高弦偏右 */
    panCenterString: 3.5,
    /**
     * 声像后补偿增益。StereoPanner 中心位按等功率定律每声道 0.707，
     * 相对旧链路（mono up-mix 到左右两声道）整体低约 3dB；乘 √2 补平。
     */
    panCompensationGain: Math.SQRT2,
    /** stop/pause 时把共享混响返回压掉的时长（秒），避免残留空间尾巴 */
    roomStopFadeSec: 0.03,
} as const;

/**
 * Karplus-Strong 激励与弦参数（可调音色旋钮）。
 *
 * 与 {@link KARPLUS_ARTICULATION} 的分工：那边管技法时长/音量，
 * 这里管“拨弦本身”的激励、反馈滤波与力度响应。SoundFont 侧不读。
 */
export const KARPLUS_SYNTHESIS = {
    /**
     * 每弦反馈低通权重 [w2, w3]（w1 = 1 - w2 - w3）。
     * w1 越小低通越强、音色越暖；高音弦保留更多高频。
     */
    stringFeedbackWeights: [
        [0.18, 0.08], // 1 弦
        [0.19, 0.09], // 2 弦
        [0.21, 0.09], // 3 弦
        [0.22, 0.14], // 4 弦
        [0.24, 0.16], // 5 弦
        [0.25, 0.19], // 6 弦
    ] as ReadonlyArray<readonly [number, number]>,
    /** 每弦延音系数（乘到 sustain 上）：低音弦稍长、高音弦稍短 */
    stringSustainFactor: [0.92, 0.92, 0.97, 1.0, 1.03, 1.05],
    /** 每弦基准拨弦位置（距琴桥的弦长比例） */
    stringPickPosition: [0.10, 0.11, 0.12, 0.13, 0.14, 0.15],
    /** 把位对拨弦位置比例的放大指数：手指位置固定时，有效弦长越短比例越大 */
    fretPickPositionFactor: 0.75,
    /** 拨弦位置上下限（太小接近琴桥、太大会让梳状零点过低而发空） */
    minPickPosition: 0.02,
    maxPickPosition: 0.32,
    /** 把位对延音的轻微削弱（每品） */
    fretDampingPerFret: 0.004,
    /** 力度 → 合成强度 0..1（未标注按 normal） */
    dynamicsStrength: { soft: 0.25, normal: 0.55, accent: 1.0 } as Record<'soft' | 'normal' | 'accent', number>,
    /** 激励低通截止的 soft / accent 两端（Hz），按强度指数插值 */
    excitationLowpassSoftHz: 900,
    excitationLowpassAccentHz: 7000,
    /** 每弦激励亮度系数（乘在低通截止上） */
    stringBrightness: [1.25, 1.15, 1.0, 0.9, 0.8, 0.7],
    /** 拨片/手指瞬态时长（秒） */
    transientSec: 0.004,
    /** 瞬态强度（相对激励 RMS），再乘力度强度 */
    transientStrength: 1.2,
    /**
     * 激励 RMS 归一化目标：低/中音弦的起音对齐 P0（0.25 会整体响约 6dB）；
     * 高音弦因激励更亮仍残留约 +2dB。力度只改频谱与衰减，不靠这里改响度。
     */
    excitationRms: 0.12,
    /** 力度对延音的缩放：轻拨收得快、重拨稍长 */
    dynamicsSustain: { soft: 0.85, normal: 1.0, accent: 1.1 } as Record<'soft' | 'normal' | 'accent', number>,
    /** 力度对反馈阻尼的缩放（>1 更暗、<1 更亮） */
    dynamicsDamping: { soft: 1.15, normal: 1.0, accent: 0.85 } as Record<'soft' | 'normal' | 'accent', number>,
} as const;

// ============================================================
// AI 即兴生成配置
// ============================================================

/** DeepSeek API 调用配置（endpoint / 模型 / 温度 / 最大 token） */
export const DEEPSEEK_CONFIG = {
    endpoint: 'https://api.deepseek.com/v1/chat/completions',
    model: 'deepseek-v4-flash',
    temperature: 0.8,
    maxTokens: 4096,
};

/** AI 请求超时（毫秒）：兜底，避免无限挂起，超时给出明确错误 */
export const AI_TIMEOUT_MS = 60000;

/**
 * 「本地底稿 + AI 表现扩展」两段请求的参数。
 *
 * intent 只把本地未消费的残差结构化，温度低、输出短；patch 在已合法的
 * 底稿上加花，允许更高温度，但条数设上限，避免 AI 把每个音都改一遍。
 */
export const IMPROV_AI_CONFIG = {
    /** 即兴描述 → 意图层：只做结构化，温度低、输出短 */
    intent: { temperature: 0.2, maxTokens: 800 },
    patch: { temperature: 0.8, maxTokens: 2048, maxPatches: 128 },
} as const;

export interface ImprovSelectOption {
    /** 提交给 AI 的值 */
    value: string;
    /** 界面显示标签 */
    label: string;
    /** 注入 prompt 的提示（可选，密度/风格用） */
    hint?: string;
}

export const IMPROV_CONFIG = {
    numMeasures: {
        default: 4,
        min: 3,
        options: [2, 4, 8, 12, 16] as number[],
    },
    scaleTypes: [
        { value: 'Major (Ionian)', label: '大调 (Ionian)' },
        { value: 'Natural Minor (Aeolian)', label: '自然小调 (Aeolian)' },
        { value: 'Harmonic Minor', label: '和声小调' },
        { value: 'Pentatonic Major', label: '大调五声音阶' },
        { value: 'Pentatonic Minor', label: '小调五声音阶' },
        { value: 'Blues', label: '布鲁斯音阶' },
        { value: 'Dorian', label: 'Dorian' },
        { value: 'Mixolydian', label: 'Mixolydian' },
    ] as ImprovSelectOption[],
    // hint 是 prompt 资产：由 buildUserPrompt 注入 user prompt，UI 只读 label（fillSelect），
    // 所以改这里的文案不会影响界面。多行文本用 [].join('\n')，避免手写 \n 转义与模板字符串的缩进污染。
    styles: [
        {
            value: 'Jazz',
            label: '爵士',
            hint: [
                '定位：标准爵士三重奏里的一段独奏，摇摆、留白、语气松弛。',
                '律动与节奏：八分(0.125)与四分(0.25)为主；摇摆感靠"长-短"成对形成（0.25 接 0.125，约 2:1 的听感），并大量切分——让音从弱拍进入、跨过强拍；句尾用 0.5 拉长。本系统不支持三连音，不要写三连音。',
                '旋律与乐句：以三音、七音这类和弦色彩音为骨架，弱拍上填经过音与邻音；动机短小（2-3 个音），靠整体下行模进推进；乐句收在色彩音上，留一点"话没说完"的悬置感，别每次都落回主音。',
                '演奏法：同一根弦上相差 1-2 品的音用 hammerOn / pullOff 做快速装饰（如中高把位 7→5 品 pullOff）；两个乐句之间换把用 slide（如 5→7 品）带出来；**长音加 vibrato 让它有呼吸**，句尾可以用 bend（"bendAmount": 0.5 或 1）推一下再落，这是爵士句尾的常用语气。',
                '力度：爵士的轻重对比很清楚——强拍和句首 accent，弱拍上那些经过音/邻音用 soft；一路平着弹就是练习曲。',
                '反例：不要每拍都塞满八分、音音相连不给休止（那是练习曲）；不要所有乐句都从主音起、都在主音落；不要写成方整的四分音符行进；不要一个揉弦都没有。',
            ].join('\n'),
        },
        {
            value: 'Blues',
            label: '布鲁斯',
            hint: [
                '定位：十二小节布鲁斯里的一段独奏，粗粝、问答式，像人声在喊话。',
                '律动与节奏：八分(0.125)与四分(0.25)为主，摇摆靠"长-短"成对近似——长音给足、短音抢进来；重音落在第 1、3 拍和乐句的第一个音。本系统不支持三连音，不要写三连音。',
                '旋律与乐句：小调五声音阶加 b3 / b5 / b7 的蓝调音，核心是半音邻音反复游移（b3→3、b5→5、b7→7），在同一个位置"蹭"出味道；乐句短，两小节一问、两小节一答，答句常重复问句的句头再换尾。',
                '演奏法：**推弦与揉弦是布鲁斯的灵魂**——b3→3 用 bend（"bendAmount": 1）抹上去，长音挂 vibrato 让它"唱"起来，句尾的推弦可加 "bendRelease": true 推上去再放回来；同一根弦上 3→5、5→6 品这类相邻音用 hammerOn / pullOff 反复游移；把位可在 5-8 品与 12-15 品之间呼应。',
                '力度：问答结构靠力度做出来——问句起音 accent，答句收束音 accent，中间游移的短音压成 soft；全句等响就听不出"喊话"感。',
                '反例：不要整段只是五声音阶上下行（音阶练习的听感）；不要一句推弦/揉弦都没有（那是布鲁斯最刺耳的缺失）；不要每个乐句一样长、都从同一个音起；不要一路均匀八分扫过去，布鲁斯要"拖"。',
            ].join('\n'),
        },
        {
            value: 'Rock',
            label: '摇滚',
            hint: [
                '定位：失真音色下的独奏段落，节奏硬、动机抓耳，冲击力优先。',
                '律动与节奏：八分(0.125)为骨架，第 1、3 拍上的音给足时值、重音明确；弱拍插 0.0625 十六分做冲刺；句末用一个 0.5 或 1 的长音砸下来收束。',
                '旋律与乐句：以五声音阶的三音动机为单位（如 1-b3-4），原样重复两三次后移调或换尾；音区偏高把位（12-17 品）；段落尾部从高把位快速下行回到低音区收束。',
                '演奏法：12-17 品同一根弦上相差 1-2 品的音用 hammerOn / pullOff 连打做跑句；跨把用 slide（如 12→15 品）制造滑入的冲劲；低音弦空弦（6 弦 0 品）可作动机的低音锚点。',
                '反例：不要四小节用同一个节奏型复制粘贴（听感是循环伴奏不是独奏）；不要整段待在 1-5 品慢慢爬；不要句末不给长音，让段落没有落点。',
            ].join('\n'),
        },
        {
            value: 'Folk',
            label: '民谣',
            hint: [
                '定位：木吉他自弹自唱般的间奏，旋律像在唱歌，不炫技。',
                '律动与节奏：四分(0.25)与八分(0.125)为主，律动方整平稳、重音落在每小节第一拍；常用 0.25 + 0.125 + 0.125 的分解型；乐句之间给休止符换气。',
                '旋律与乐句：围绕调内音阶做级进与三度跳进，旋律线长、气息宽，要能唱得出来；动机以两小节为单位成对出现，第二句用第一句的句头、换掉句尾；句尾落在主音或五音上，收得干净。',
                '演奏法：多用双音与和弦琶音——同一 chordGroup 里放 3-4 个音并给 arpeggio；大量用空弦音（0 品）让音色透亮；hammerOn / pullOff 只作轻点，换把用 slide（如 5→7 品）连接两句。',
                '反例：不要连续一串十六分音符平铺（民谣不靠速度）；不要为了炫技让音区乱跳，旋律要唱得出来；不要整段只用单音——双音和琶音是它的底色。',
            ].join('\n'),
        },
        {
            value: 'Classical',
            label: '古典',
            hint: [
                '定位：尼龙弦古典吉他的独奏乐句，工整连贯，用分解和弦与音阶跑动说话，不靠摇摆。',
                '律动与节奏：四分(0.25)与八分(0.125)均匀推进，不做摇摆与切分；十六分(0.0625)用于成串的音阶或分解和弦跑动，跑动前后各用 0.5 长音当框架；乐句按两小节一句规整划分。',
                '旋律与乐句：以三度、六度音程与分解和弦为骨架，音阶跑动要成串（上行级进后下行，或反之），不做没有准备的跳进；乐句走"弱起—展开—落回"的弧线，收在调内稳定音上。',
                '演奏法：低把位 1-7 品的分解和弦与音阶为主，需要变音色时换到 12 品附近；同一根弦相差 1-2 品的音用 hammerOn / pullOff 做圆滑连奏，换把用 slide 且落点要准；低音弦空弦（0 品）作持续音。',
                '反例：不要摇摆、不要切分、不要布鲁斯式的半音游移（那不是这个风格的语言）；不要四小节用同一个节奏型复制粘贴；不要全部停在 1-5 品匀速念经式八分。',
            ].join('\n'),
        },
    ] as ImprovSelectOption[],
    // 密度与风格正交：只描述"音符多密、多长"，不写风格词、把位、技法
    densities: [
        {
            value: '低',
            label: '低（长音居多）',
            hint: [
                '以长音为主：0.5 与 0.25 撑起大部分时值，0.125 只作偶尔的加花。',
                '音符稀疏，一个 4/4 小节里常只有两三个发音，其余用休止符(isRest: true)补齐容量——让每个音都听得清楚。',
                '长音就给足，不要在长音中间插碎音，句子听起来是"唱"而不是"说"。',
            ].join('\n'),
        },
        {
            value: '中',
            label: '中',
            hint: [
                '0.25 与 0.125 交替为主体，0.0625 只作装饰性的快速经过。',
                '发音与休止大致各半，一小节里通常四到六个发音，密度有松有紧。',
                '乐句尾部用一个 0.5 长音收住，句子内部可以密集。',
            ].join('\n'),
        },
        {
            value: '高',
            label: '高（快速乐句）',
            hint: [
                '以 0.125 与 0.0625 为主，成串的十六分跑动构成乐句主体。',
                '一个乐句内部保持同一种密度；跑动之间用 0.25 或 0.5 的长音"落地"，否则听感会糊成一片。',
                '休止符少而关键：放在乐句与乐句之间换气，不要放在句子内部。',
            ].join('\n'),
        },
    ] as ImprovSelectOption[],
};

/** 取某个选项列表里指定 value 的提示 */
export function getHint(options: ImprovSelectOption[], value: string): string | undefined {
    return options.find(o => o.value === value)?.hint;
}

// ============================================================
// 本地即兴生成配置
// ============================================================

/** 本地即兴面板可选的和弦进行（级数以当前调性展开） */
export interface LocalProgressionOption {
    value: string;
    label: string;
    steps: readonly ProgressionStep[];
}

export const LOCAL_PROGRESSIONS: readonly LocalProgressionOption[] = [
    { value: 'I', label: '无（I 级）', steps: [1] },
    { value: 'I-IV-V-I', label: 'I–IV–V–I', steps: [1, 4, 5, 1] },
    { value: 'ii-V-I', label: 'ii–V–I', steps: [2, 5, 1] },
    { value: 'I-V-vi-IV', label: 'I–V–vi–IV', steps: [1, 5, 6, 4] },
    { value: 'I-vi-IV-V', label: 'I–vi–IV–V', steps: [1, 6, 4, 5] },
];

/** 标准五型指法的窗口宽度（品）。C 大调 La = 5-8 即 4 品窗口 */
export const FINGERING_PATTERN_SPAN = 4;

/**
 * 本地即兴生成参数。
 *
 * 与 {@link IMPROV_CONFIG} 分开：后者是 AI 的散文 prompt 资产（hint），
 * 这里必须是机器可读的数字权重。两边的风格/密度/音阶取值集合要保持一致，
 * 由 `tests/core/config.localImprov.test.ts` 的漂移测试钉住。
 *
 * 本地路径允许 2 小节；AI 路径仍按 IMPROV_CONFIG 的 min=3 夹取，互不影响。
 */
export const LOCAL_IMPROV_CONFIG: LocalImprovConfig = {
    numMeasures: {
        default: 4,
        min: 2,
        max: 16,
        options: [...IMPROV_CONFIG.numMeasures.options],
    },
    timeSignatures: ['2/2', '2/4', '3/4', '4/4', '5/4', '6/8', '7/8', '9/8', '12/8'],
    chordsPerMeasure: {
        default: 1,
        min: 1,
        max: 16,
        options: [1, 2, 4],
    },
    defaults: {
        numMeasures: 4,
        key: SCORE_DEFAULTS.key,
        scaleType: 'Major (Ionian)',
        style: 'Rock',
        density: '中',
        timeSignature: SCORE_DEFAULTS.timeSignature,
        tuning: { ...SCORE_DEFAULTS.tuning },
        seed: 1,
    },
    practiceProfiles: {
        none: { expressionScale: 1, maxLeapSemitones: null, keepPosition: false },
        fretboard: { expressionScale: 0.25, maxLeapSemitones: 3, keepPosition: true },
        ear: { expressionScale: 0.2, maxLeapSemitones: 3, keepPosition: true },
        technique: { expressionScale: 1, maxLeapSemitones: null, keepPosition: false },
        warmup: { expressionScale: 0.5, maxLeapSemitones: 4, keepPosition: true },
    },
    densityProfiles: {
        低: {
            durations: [
                { duration: 0.5, weight: 0.55 },
                { duration: 0.25, weight: 0.35 },
                { duration: 0.125, weight: 0.1 },
            ],
            restProbability: 0.28,
            minNotesPerMeasure: 2,
        },
        中: {
            durations: [
                { duration: 0.25, weight: 0.4 },
                { duration: 0.125, weight: 0.4 },
                { duration: 0.5, weight: 0.1 },
                { duration: 0.0625, weight: 0.1 },
            ],
            restProbability: 0.15,
            minNotesPerMeasure: 3,
        },
        高: {
            durations: [
                { duration: 0.125, weight: 0.45 },
                { duration: 0.0625, weight: 0.3 },
                { duration: 0.25, weight: 0.25 },
            ],
            restProbability: 0.07,
            minNotesPerMeasure: 4,
        },
    },
    styleProfiles: {
        Jazz: {
            durations: [
                { duration: 0.125, weight: 0.45 },
                { duration: 0.25, weight: 0.3 },
                { duration: 0.0625, weight: 0.15 },
                { duration: 0.5, weight: 0.1 },
            ],
            preferredFretMin: 5,
            preferredFretMax: 12,
            registerCenterMidi: 64,
            registerRangeSemitones: 21,
            maxLeapSemitones: 7,
            motifLength: 5,
            repetitionProbability: 0.45,
            accentProbability: 0.35,
            softProbability: 0.35,
            bendProbability: 0.12,
            vibratoProbability: 0.18,
            palmMuteProbability: 0,
            hammerPullProbability: 0.18,
            slideProbability: 0.06,
            deadNoteProbability: 0.02,
            staccatoProbability: 0.06,
            letRingProbability: 0.12,
            harmonicProbability: 0.03,
            naturalHarmonicShare: 0.5,
            pinchHarmonicShare: 0.35,
            chordProbability: 0.2,
            secondVoicingProbability: 0.5,
            arpeggioProbability: 0.35,
            strumProbability: 0.05,
            phrase: {
                measures: 2,
                contours: ['arch', 'wave', 'descending', 'ascending'],
                endRestProbability: 0.3,
                cadenceMinDuration: 0.5,
                shiftProbability: 0.65,
                shiftFrets: 3,
            },
        },
        Blues: {
            durations: [
                { duration: 0.125, weight: 0.45 },
                { duration: 0.25, weight: 0.3 },
                { duration: 0.0625, weight: 0.15 },
                { duration: 0.5, weight: 0.1 },
            ],
            preferredFretMin: 5,
            preferredFretMax: 12,
            registerCenterMidi: 62,
            registerRangeSemitones: 19,
            maxLeapSemitones: 5,
            motifLength: 4,
            repetitionProbability: 0.4,
            accentProbability: 0.4,
            softProbability: 0.3,
            bendProbability: 0.25,
            vibratoProbability: 0.25,
            palmMuteProbability: 0,
            hammerPullProbability: 0.2,
            slideProbability: 0.1,
            deadNoteProbability: 0.04,
            staccatoProbability: 0.08,
            letRingProbability: 0.12,
            harmonicProbability: 0.04,
            naturalHarmonicShare: 0.5,
            pinchHarmonicShare: 0.35,
            chordProbability: 0.18,
            secondVoicingProbability: 0.5,
            arpeggioProbability: 0.15,
            strumProbability: 0.05,
            phrase: {
                measures: 2,
                contours: ['descending', 'arch', 'wave', 'ascending'],
                endRestProbability: 0.45,
                cadenceMinDuration: 0.5,
                shiftProbability: 0.45,
                shiftFrets: 2,
            },
        },
        Rock: {
            durations: [
                { duration: 0.125, weight: 0.45 },
                { duration: 0.25, weight: 0.25 },
                { duration: 0.0625, weight: 0.2 },
                { duration: 0.5, weight: 0.1 },
            ],
            preferredFretMin: 5,
            preferredFretMax: 17,
            registerCenterMidi: 67,
            registerRangeSemitones: 24,
            maxLeapSemitones: 7,
            motifLength: 5,
            repetitionProbability: 0.5,
            accentProbability: 0.45,
            softProbability: 0.2,
            bendProbability: 0.12,
            vibratoProbability: 0.1,
            palmMuteProbability: 0.25,
            hammerPullProbability: 0.18,
            slideProbability: 0.08,
            deadNoteProbability: 0.08,
            staccatoProbability: 0.1,
            letRingProbability: 0.1,
            harmonicProbability: 0.06,
            naturalHarmonicShare: 0.5,
            pinchHarmonicShare: 0.35,
            chordProbability: 0.18,
            secondVoicingProbability: 0.5,
            arpeggioProbability: 0.1,
            strumProbability: 0.3,
            phrase: {
                measures: 2,
                contours: ['ascending', 'arch', 'descending', 'wave'],
                endRestProbability: 0.2,
                cadenceMinDuration: 0.5,
                shiftProbability: 0.55,
                shiftFrets: 3,
            },
        },
        Folk: {
            durations: [
                { duration: 0.25, weight: 0.4 },
                { duration: 0.125, weight: 0.4 },
                { duration: 0.5, weight: 0.15 },
                { duration: 0.0625, weight: 0.05 },
            ],
            preferredFretMin: 0,
            preferredFretMax: 7,
            registerCenterMidi: 62,
            registerRangeSemitones: 19,
            maxLeapSemitones: 5,
            motifLength: 4,
            repetitionProbability: 0.35,
            accentProbability: 0.3,
            softProbability: 0.25,
            bendProbability: 0,
            vibratoProbability: 0.06,
            palmMuteProbability: 0,
            hammerPullProbability: 0.12,
            slideProbability: 0.06,
            deadNoteProbability: 0,
            staccatoProbability: 0.04,
            letRingProbability: 0.18,
            harmonicProbability: 0.02,
            naturalHarmonicShare: 0.5,
            pinchHarmonicShare: 0.35,
            chordProbability: 0.2,
            secondVoicingProbability: 0.5,
            arpeggioProbability: 0.45,
            strumProbability: 0.15,
            phrase: {
                measures: 2,
                contours: ['arch', 'wave', 'ascending', 'descending'],
                endRestProbability: 0.3,
                cadenceMinDuration: 0.5,
                shiftProbability: 0.35,
                shiftFrets: 2,
            },
        },
        Classical: {
            durations: [
                { duration: 0.25, weight: 0.35 },
                { duration: 0.125, weight: 0.4 },
                { duration: 0.0625, weight: 0.2 },
                { duration: 0.5, weight: 0.05 },
            ],
            preferredFretMin: 0,
            preferredFretMax: 12,
            registerCenterMidi: 64,
            registerRangeSemitones: 24,
            maxLeapSemitones: 7,
            motifLength: 5,
            repetitionProbability: 0.25,
            accentProbability: 0.25,
            softProbability: 0.25,
            bendProbability: 0,
            vibratoProbability: 0.08,
            palmMuteProbability: 0,
            hammerPullProbability: 0.15,
            slideProbability: 0.05,
            deadNoteProbability: 0,
            staccatoProbability: 0.03,
            letRingProbability: 0.15,
            harmonicProbability: 0.03,
            naturalHarmonicShare: 0.5,
            pinchHarmonicShare: 0.35,
            chordProbability: 0.12,
            secondVoicingProbability: 0.5,
            arpeggioProbability: 0.5,
            strumProbability: 0.02,
            phrase: {
                measures: 2,
                contours: ['arch', 'descending', 'wave', 'ascending'],
                endRestProbability: 0.25,
                cadenceMinDuration: 0.5,
                shiftProbability: 0.6,
                shiftFrets: 3,
            },
        },
    },
    playability: {
        fretMin: 0,
        fretMax: 24,
        maxHandSpan: 5,
        maxStringJump: 2,
        maxLeapSemitones: 7,
        // 句间换把与全曲收束允许的最大音程（一个八度）；句内仍按风格上限。
        maxPhraseLeapSemitones: 12,
        minBendDuration: 0.125,
        minBendReleaseDuration: 0.25,
        minVibratoDuration: 0.25,
        minPalmMuteDuration: 0.125,
        palmMuteStrings: [4, 6],
        minConnectDuration: 0.0625,
        maxHammerPullFrets: 2,
        maxSlideFrets: 7,
        minDeadNoteDuration: 0.125,
        minStaccatoDuration: 0.0625,
        minLetRingDuration: 0.25,
        minHarmonicDuration: 0.25,
        deadNoteStrings: [4, 6],
        pinchHarmonicStrings: [4, 6],
        // 12 品自然泛音的发声音高与按弦音相同，不会让旋律跳八度。
        naturalHarmonicFrets: [12],
        // 人工/捏弦泛音的触弦点位差；12 = 高八度。5 会高两个八度，先不启用。
        harmonicFrets: [12],
        minChordDuration: 0.25,
        maxChordVoices: 3,
        maxVoicingSpanSemitones: 12,
        minVoicingGapSemitones: 3,
        maxChordSpanFrets: 5,
        maxChordStringSpan: 4,
    },
    description: {
        // 常见描述最多两三段；留一点余量，异常长文本不无限展开。
        maxSegments: 8,
        // 残差要交给 AI 做补全，先按保守字符预算；扫描阶段不截断。
        maxResidualChars: 400,
    },
};
