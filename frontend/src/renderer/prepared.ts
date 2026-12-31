import { api, normalizeConfigForRequest, type VideoConfig } from './api/client'
import { readPrivacyMode } from './privacy'
import { useStore } from './store'

type Request =
  | { action: 'prepare'; config: Partial<VideoConfig>; id: string }
  | { action: 'preflight' | 'render'; id: string; confirm: boolean; deadline: number }

function changedFields(before: VideoConfig, now: VideoConfig) {
  return (Object.keys({ ...before, ...now }) as (keyof VideoConfig)[])
    .filter(key => JSON.stringify(before[key]) !== JSON.stringify(now[key]))
}

function runConfig(config: VideoConfig) {
  if (!config.hook_dir.trim()) throw new Error('missing hook')
  const groups = config.body_groups.filter(group => group.enabled)
  if (config.body_mode === 'grouped' && (!groups.length || groups.some(group =>
    !group.folder.trim() || !Number.isInteger(Number(group.clip_count)) || Number(group.clip_count) < 1
    || (!group.full_duration && !(Number(group.clip_duration) >= 0.5))))) throw new Error('invalid groups')
  const concurrency = Number(config.concurrent_tasks)
  return normalizeConfigForRequest({
    ...config,
    body_dirs: config.body_dirs.length ? config.body_dirs : [config.hook_dir],
    concurrent_tasks: Number.isFinite(concurrency) && concurrency >= 1 ? Math.floor(concurrency) : 3,
  })
}

// Keep source paths inside the desktop session. Reloading the window invalidates the ticket.
export function createPreparedHandler() {
  let ticket: { id: string; config: VideoConfig } | undefined
  let busy = false
  const fail = (message: string, changed_fields: string[] = []) =>
    ({ ok: false, render_started: false, message, changed_fields })
  return async (req: Request): Promise<Record<string, unknown>> => {
    if (busy) return fail('上一条准备请求仍在处理，请先核对进度。')
    if (req.action === 'prepare') {
      ticket = undefined
      const update = { ...req.config }
      const current = useStore.getState().config
      if (update.srt_dir?.trim()) update.enable_srt = true
      if (update.finished_hook === false) {
        update.apply_voice_to_hook = true
        update.apply_srt_to_hook = true
        update.apply_watermark_to_hook = true
        update.vol_hook_orig = current.vol_orig
      }
      if (update.bgm_dir?.trim() && current.bgm_tracks) {
        const tracks = structuredClone(current.bgm_tracks)
        const track = update.apply_bgm_to_hook === false ? tracks.body : tracks.full
        track.enabled = true
        track.path = update.bgm_dir
        if (update.vol_bgm != null) track.volume = update.vol_bgm
        if (update.bgm_r != null) track.overlap = update.bgm_r
        update.bgm_tracks = tracks
      }
      useStore.getState().setConfig(update)
      if (readPrivacyMode()) return { ok: true, render_started: false, snapshot_unavailable: 'privacy' }
      ticket = { id: req.id, config: structuredClone(useStore.getState().config) }
      return { ok: true, prepared_id: req.id, render_started: false }
    }
    if (!ticket || ticket.id !== req.id) return fail('准备编号已失效，请重新准备。')
    if (req.action !== 'preflight' && (req.action !== 'render' || req.confirm !== true))
      return fail('需要明确授权才能开始渲染。')
    const snapshot = ticket
    const stale = () => {
      if (readPrivacyMode()) return fail('隐私模式下不能通过准备编号运行。')
      if (!Number.isFinite(req.deadline) || Date.now() >= req.deadline) return fail('请求已过期。')
      const fields = changedFields(snapshot.config, useStore.getState().config)
      if (fields.length) {
        ticket = undefined
        return fail('界面设置已变化，请核对变化字段后重新准备。', fields)
      }
    }
    const invalid = stale()
    if (invalid) return invalid
    busy = true
    try {
      const config = runConfig(snapshot.config)
      const check = await api.preflight(config)
      if (check.ok !== true) return fail('预检未通过，请核对素材和参数。')
      const changed = stale()
      if (changed) return changed
      if (req.action === 'preflight') return { ok: true, render_started: false, capacity: check.capacity }
      // Consume before dispatch so an interrupted response cannot start a second task.
      ticket = undefined
      const result = await api.createTask(config)
      if (!result.task_id) throw new Error('missing task ID')
      return { ok: true, render_started: true, task_id: result.task_id, status: 'pending', capacity: check.capacity }
    } catch {
      if (!ticket) return { ok: false, render_started: null, message: '提交结果未知，请核对任务列表，勿重复提交。' }
      return fail('配置无效或预检失败，请在界面核对。')
    } finally {
      busy = false
    }
  }
}
