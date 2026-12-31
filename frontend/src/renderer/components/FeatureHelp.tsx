import { useId, useRef } from 'react'
import { createPortal } from 'react-dom'

export const HELP: Record<string, string> = {
  hook: '每条视频的首段。随机抽取符合时长的片段；勾选“按原素材时长”后完整使用原片，随机轮换，用完一轮再重复。',
  body: '普通模式从所选文件夹随机抽取后段。分组模式最多 10 组，点击“添加分组”扩展，按 Body 1→10 拼接，各组内随机抽取。Body 旁的设置可统一放大、居中裁切所有后段。普通 Body 和各组可独立开启“按原素材时长”，从开头使用完整视频，忽略固定秒数及该组重叠率，段数不变。按 BGM 时长时仍循环补足、尾段裁短以对齐音频；同一组内不会重复抽同一原片来凑数。',
  bgm: '三条可选配乐可同时叠加：全片从 0 秒覆盖成片；Hook 从 0 秒播放至首段结束；Body 从实际首段结束后开始。每轨从目录随机选一条，只有一条就固定使用，也支持直接选文件。各轨独立启用、音量、渐入渐出；音乐过长裁尾，新建 Body 配乐默认随机拼接补齐（每轮洗牌、末段裁尾），全片和 Hook 默认循环，也可选播完停止。按全片 BGM 时长时，全片音乐从头完整播放一次，另外两轨不决定时长。0% 静音，但全片音乐仍可决定视频时长。',
  voice: '可选。从目录随机选一条配音，从开头播放；不足部分保持静音。“Body 开”表示从 Hook 结束后开始，关闭则从视频开头开始。',
  srt: '选择包含 SRT 文件的目录并开启字幕。随机选一份字幕，烧录进视频；时间轴超出成片部分会截断。Body 开表示字幕时间轴整体从 Hook 结束后开始。',
  watermark: '可选图片或 GIF 水印，叠加到画面中央。Body 开表示不覆盖 Hook。请使用有授权的素材。',
  output: '成品保存位置；每款会使用对应的输出目录。任务完成后，可在“产出”页打开视频或所在文件夹。',
  首段: '固定 Hook 裁切时长（秒）。勾选“按原素材时长”后忽略此数值，保留每个 Hook 的完整长度。',
  后段: '普通 Body 单段秒数。“按原素材时长”开启后忽略此数值，随机抽完整原片，按实际时长累计；关闭恢复原秒数。分组可逐组开启。按 BGM 时长时，最后一段仍可能裁短。',
  片段: '普通模式的总片段数，包含 1 个 Hook。按 BGM 时长生成时自动计算，原手动设置保留，切回后恢复。',
  数量: '目标输出数量。不会因为 BGM 文件数量增加而自动增加；Hook 可用切片不足时可能下调产量，详情见日志。',
  并发: '同时编码的视频数。过高可能耗尽显存或内存，硬件资源不足时会降低并发或回退 CPU；不是越高越快。',
  Hook: 'Hook 原素材裁切重叠率，填写 0～1。完整 Hook 模式忽略此数值；固定时长模式填 1 时允许反复选用首段切片。',
  Body: 'Body 原素材裁切重叠率，填写 0～1。0 表示切片起点相隔一整段；数值越大，可选起点越密。不是视频转场时长。“按原素材时长”的组忽略此值，全部开启时此项置灰。',
  Hook声: 'Hook 原声音量。0% 静音，100% 保持原音量；有多个音轨时会混合。',
  Body声: 'Body 原声音量。0% 静音，100% 保持原音量。不选 BGM 不会自动改变原声音量。',
  BGM: '背景音乐音量。0% 静音，但所选 BGM 仍可用于决定视频时长。',
  分辨率: '输出画面的宽×高，例如 1080*1920 是竖屏。素材会等比缩放并裁切铺满画面，分辨率越高通常越耗时。',
  码率: '视频编码的数据量，例如 8000k。更高通常文件更大；不能恢复原素材已丢失的细节。',
  随机分辨率: '独立于去重变换。每条成片从短边范围内随机选一次尺寸，保持上方手动分辨率的精确宽高比，宽高均为偶数；短边填写 128–7680 的整数像素，上限对应的尺寸须在 8K 画幅预算内（长边≤8192，总像素≤35389440）。9:16 的 1080–1440 范围共有 21 种合法尺寸，短边步进 18px，允许重复，不保证每条唯一。关闭后恢复手动分辨率，范围设置保留。较大的输出分辨率会增加性能负担和耗时。',
  随机码率: '独立于去重变换。每条成片从范围内随机选一次整数码率，单位 kbps，支持 100–200000。开启时忽略上方固定码率，关闭后恢复原值，范围设置保留。允许重复，不保证每条唯一。较高的码率通常增大文件，也可能增加编码负担和耗时。',
  帧率: '每秒画面数量，例如 24、30 或 30000/1001。高帧率通常增加编码负担；按音频匹配允许一帧以内的对齐误差。',
  gpu: '自动尝试可用的硬件编码器。不可用时回退 CPU，原因显示在日志。字幕、缩放等处理仍可能使用 CPU，GPU 不一定满载。',
  cover: '独立于去重变换，从本条实际选中的 Hook / Body 素材片段随机抽一帧、缩放裁切，合并主编码，不再整片二次转码。封面不包含软件后加的字幕、水印或去重效果。替换不改变时长和音频；插入增加一帧静音画面，原音画同步后移。平台是否用首帧作封面由平台决定。',
  variants: '开启后，一刀不剪会处理整条混剪成片，随总强度调整运镜、色彩、速度和声音，与混剪共用一次编码。按片段数量生成时，实际时长和帧率可能变化。按全片 BGM 时长生成时，应用画面和编码处理，保留完整音频和原时间线。0% 仍走基础处理，关闭开关即可完全跳过。',
  subtitle: '字幕位置控制在画面中的上下位置；字号按画面高度比例计算，字体为内置思源黑体。拖动时显示简易预览，松开消失，实际排版取决于字幕长度。',
  finished: '成品 Hook 默认保留首段原声（100%），配音、字幕、水印默认仅作用于 Body。三轨配乐独立控制，切换成品 Hook 不清空或关闭已选音乐；可主动添加 Hook BGM。添加配乐不会退出成品 Hook 状态。',
  duration: '按片段数量：使用手动段数。按全片 BGM 时长：每条输出随机抽一条完整全片音乐，从头播放一次；多余 Body 裁尾，不足按组循环补齐，Hook / Body BGM 不决定时长。全片音乐必须选择并启用，音量可为 0%。Hook 更长时保留 Hook 并提示音乐未覆盖，仍可生成。插入随机首帧额外增加一帧。',
  actions: '预检产能：检查素材和预计产量。启动渲染：开始输出。清除记录：清除已使用 Hook 切片记录，不删素材。停止：停止所有运行任务；任务页每行的停止只影响该任务。继续：等待停止清理结束，沿用原任务参数，只补未产出项，保留已有视频和日志；左侧后来改的参数不影响续跑。仅支持本次软件运行期间的生产任务，不支持软件重启后恢复或继续旧压测。智能压测：在当前输出盘，用相同的 8 条素材组合比较 1～4 路完整成品耗时，再复测最快两档；包含封面和变换。差距 5% 内优先较低并发，处理失败或降级的轮次不自动推荐。不能与生产同时运行，可在任务页停止；样片测试后清理，不消耗正式裁切记录。',
}

export function FeatureHelp({ topic, title, tutorial = false }: { topic?: string; title?: string; tutorial?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const id = useId()
  const heading = tutorial ? '简易教程' : `${title || topic}说明`
  function open() {
    const el = dialog.current
    if (!el) return
    el.showModal()
    if (!tutorial) {
      const box = trigger.current!.getBoundingClientRect()
      el.style.margin = '0'
      el.style.left = `${Math.max(12, Math.min(box.left, window.innerWidth - el.offsetWidth - 12))}px`
      el.style.top = `${Math.max(12, Math.min(box.bottom + 8, window.innerHeight - el.offsetHeight - 12))}px`
    }
  }
  return <>
    <button ref={trigger} type="button" className={tutorial ? 'tutorial-trigger' : 'feature-help-trigger'}
      aria-label={heading} aria-haspopup="dialog" onClick={open}>{tutorial ? '简易教程' : <span className="feature-help-glyph">?</span>}</button>
    {createPortal(<dialog ref={dialog} className={`feature-help-dialog ${tutorial ? 'tutorial-dialog' : ''}`}
      aria-labelledby={id} onClose={() => trigger.current?.focus()}
      onClick={event => { if (event.target === event.currentTarget) {
        const r = event.currentTarget.getBoundingClientRect()
        if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.current?.close()
      } }}>
      <div className="help-heading"><h2 id={id}>{heading}</h2><button type="button" aria-label="关闭说明" onClick={() => dialog.current?.close()}>关闭</button></div>
      {tutorial ? <div className="tutorial-content">
        <section><h3>1. 普通混剪</h3><p>选择 Hook 和 Body → 设置首段、后段秒数与总片段数 → 填输出数量 → 预检 → 启动渲染。BGM 可留空，原声和配音独立设置。</p></section>
        <section><h3>2. 按顺序分组</h3><p>切换 Body“分组”，启用需要的组，为每组选择目录、片段数和单段时长。“添加分组”最多扩展到 10 组。输出顺序：Hook → Body 1 → … → Body 10，组内随机。Hook、Body 旁的“设置”可分别配置居中放大裁切，默认 100%，不额外放大；Body 设置用于所有后段。</p></section>
        <section><h3>3. 配乐与完整音乐配视频</h3><p>全片 BGM 覆盖整条；点击“＋Hook 配乐”“＋Body 配乐”可增加两条独立音乐，三轨同时叠加。各轨独立设置音量与渐入渐出，Body 配乐选目录后，可在音量旁选择随机拼接补齐、单曲循环或播完停止。</p><p>选择并启用全片 BGM → 开启“按全片 BGM 时长”。每条输出随机使用一条完整全片音乐，Body 自动裁尾或补足；另外两轨不影响视频长度。Hook 已超过音乐时保留 Hook 并提示。素材不足不会无限重复同一切片。</p></section>
        <section><h3>4. 保护已经做好的 Hook</h3><p>点击“成品 Hook”，再按需勾选“按原素材时长”。首段原声设为 100%，字幕、配音、水印默认只用于 Body。配乐保持独立，可按需添加 Hook BGM。</p></section>
        <section><h3>5. 多款批量处理</h3><p>Hook 选择包含多个款式子目录的根目录；普通 Body 选择相同根目录，或包含同名款式子目录的另一个根目录。软件按款拆任务。同名 Body 子目录找不到时会使用整个所选 Body 目录，请先预检确认。分组 Body 使用各组指定目录，不自动按款匹配。</p></section>
        <section><h3>6. 输出与排错</h3><p>选择输出目录，按需开启字幕、GPU、随机首帧、随机分辨率或随机码率。随机分辨率以手动分辨率为比例依据，两项随机设置独立于去重变换；每条抽一次，允许重复。范围越大或输出规格越高，性能负担和耗时可能增加。日志查看裁尾、补齐、硬件降级与错误原因，产出页打开文件。各项旁边的 ? 可查看说明。</p></section>
      </div> : <p>{HELP[topic || ''] || '请根据素材与输出需求设置此项。'}</p>}
    </dialog>, document.body)}
  </>
}
